// Check the My Agent build for leftover names.
// Fails on Nod or n8n in visible text of the built web files, the main process,
// the Chrome extension and the installer script, except the reviewed list in
// rebrand/exceptions.txt; on an n8n address not in rebrand/reviewed-addresses.txt;
// on a missing licence file; on a local picture that a built page asks for but the
// build did not pack; and on a colour pair in either theme with too little contrast.
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { readFile, readdir, stat } from 'node:fs/promises';
import { basename, dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const appRoot = dirname(fileURLToPath(import.meta.url));
const rawArgs = process.argv.slice(2);
const workOptionIndex = rawArgs.indexOf('--work');
const workOption =
  workOptionIndex >= 0
    ? rawArgs[workOptionIndex + 1]
    : (rawArgs.find((arg) => arg.startsWith('--work=')) || '').slice('--work='.length);
const workDir = workOption ? resolve(appRoot, workOption) : join(appRoot, 'work');
const nodDir = join(workDir, 'nod');
const packaged = join(nodDir, 'dist', 'windows', 'My Agent-win32-x64');
const engine = join(packaged, 'resources', 'engine');

function globToRegExp(glob) {
  const escaped = glob
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '\u0000')
    .replace(/\*/g, '[^/]*')
    .replace(/\u0000/g, '.*')
    .replace(/\?/g, '[^/]');
  return new RegExp(`^${escaped}$`);
}

function parseTable(text, kind) {
  return text
    .split(/\r?\n/)
    .map((line, index) => ({ line: line.trim(), number: index + 1 }))
    .filter(({ line }) => line && !line.startsWith('#'))
    .map(({ line, number }) => {
      const parts = line.split('\t');
      if (kind === 'exception') {
        const [file, pattern, ...reason] = parts;
        if (!file || !pattern || !reason.join(' ').trim()) {
          console.error(`rebrand/exceptions.txt:${number}: needs file, pattern and reason`);
          process.exit(1);
        }
        return {
          file: globToRegExp(file.trim()),
          text: new RegExp(pattern.trim()),
          reason: reason.join(' ').trim(),
        };
      }
      const [pattern, ...reason] = parts;
      if (!pattern || !reason.join(' ').trim()) {
        console.error(`rebrand/reviewed-addresses.txt:${number}: needs address and reason`);
        process.exit(1);
      }
      return { text: new RegExp(pattern.trim()), reason: reason.join(' ').trim() };
    });
}

const exceptions = parseTable(
  await readFile(join(appRoot, 'rebrand', 'exceptions.txt'), 'utf8'),
  'exception',
);
const reviewedAddresses = parseTable(
  await readFile(join(appRoot, 'rebrand', 'reviewed-addresses.txt'), 'utf8'),
  'address',
);

const failures = [];
function fail(message) {
  failures.push(message);
}

function isExempt(path, line) {
  return exceptions.some((item) => item.file.test(path) && item.text.test(line));
}

const ADDRESS_PATTERN =
  /(?:https?:\/\/[A-Za-z0-9._~:/?#[\]@!$&'()*+,;=%-]*n8n[A-Za-z0-9._~:/?#[\]@!$&'()*+,;=%-]*|(?:[A-Za-z0-9-]+\.)+n8n\.(?:io|cloud)\b|[A-Za-z0-9._%+-]+@n8n\.io\b)/g;
// The assistant must never call itself Nod to the owner (TASK-2H, item 4).
const SELF_NAME_PATTERN = /\bI['’]m Nod\b|\bI am Nod\b/;
const TOKEN_PATTERN = /(?<![\w.-])Nod(?![\w.-])|(?<![\w.-])n8n(?![\w.-])|\bN8N\b/g;
// Visible words "Nod" or "nod" in the web build, also at the end of a sentence
// ("Reload Nod.") and in mixed case. Technical keys (nod:events, nod.prefs,
// nod-settings, /nod/, av-nod) are left out by the look-arounds; a reviewed
// exception is needed for anything else.
const WEB_WORD_PATTERN = /(?<![\w.\-/$:])[Nn]od(?![\w\-/$:])(?!\.[A-Za-z_$])/g;

function checkLine(path, lineNumber, line, web = false) {
  if (SELF_NAME_PATTERN.test(line)) {
    fail(`${path}:${lineNumber}: the assistant calls itself Nod in "${line.trim().slice(0, 180)}"`);
  }
  if (isExempt(path, line)) return;
  if (web) {
    for (const match of line.matchAll(WEB_WORD_PATTERN)) {
      if (match[0] === 'Nod' || match[0] === 'nod') {
        fail(`${path}:${lineNumber}: visible "${match[0]}" in "${line.trim().slice(0, 180)}"`);
      }
    }
  }
  const addresses = line.match(ADDRESS_PATTERN) || [];
  let reviewedCovered = line;
  for (const address of addresses) {
    const reviewed = reviewedAddresses.some((item) => item.text.test(address));
    if (!reviewed) fail(`${path}:${lineNumber}: unreviewed n8n address: ${address}`);
    else reviewedCovered = reviewedCovered.replaceAll(address, ' ');
  }
  for (const match of reviewedCovered.matchAll(TOKEN_PATTERN)) {
    fail(`${path}:${lineNumber}: "${match[0]}" in "${line.trim().slice(0, 180)}"`);
  }
}

async function checkFile(full, web = false) {
  const path = relative(nodDir, full).replaceAll('\\', '/');
  let text;
  try {
    text = await readFile(full, 'utf8');
  } catch {
    return;
  }
  text.split(/\r?\n/).forEach((line, index) => checkLine(path, index + 1, line, web));
}

const textExtensions = new Set(['.html', '.js', '.mjs', '.cjs', '.css', '.json', '.svg', '.txt']);

async function collect(directory, filter) {
  const files = [];
  async function walk(current) {
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile() && filter(full)) files.push(full);
    }
  }
  await walk(directory);
  return files.sort();
}

async function existing(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

if (!(await existing(nodDir))) {
  console.error('check: work/nod is missing. Run "node build.mjs" first.');
  process.exit(1);
}

// Built web files: the web app and the desktop setup interface.
for (const webDir of [join(nodDir, 'dist', 'web'), join(packaged, 'resources', 'app', 'ui')]) {
  for (const file of await collect(webDir, (full) => textExtensions.has(extname(full).toLowerCase()))) {
    await checkFile(file, true);
  }
}

// Main process (and preload) files from the packaged app.
const mainDir = join(packaged, 'resources', 'app', 'main');
const mainFiles = await collect(mainDir, (full) => ['.mjs', '.js'].includes(extname(full)));
if (!mainFiles.length) fail('the packaged main process files are missing; build the app first');
for (const file of mainFiles) await checkFile(file);
const preloadDir = join(packaged, 'resources', 'app', 'preload');
for (const file of await collect(preloadDir, (full) => ['.mjs', '.js'].includes(extname(full)))) {
  await checkFile(file);
}

// Every source file that My Agent ships or builds must not contain the old self-name.
// Licence and notice files are not scanned.
for (const root of [join(nodDir, 'src'), join(nodDir, 'desktop', 'main'), join(nodDir, 'desktop', 'preload'), join(nodDir, 'desktop', 'ui')]) {
  for (const file of await collect(root, (full) => {
    const rel = relative(nodDir, full).replaceAll('\\', '/');
    if (/(?:^|\/)(?:node_modules|\.local|dist|licenses|test|tests)(?:\/|$)/.test(rel)) return false;
    if (/(?:^|\/)(?:LICENSE|NOTICE)$/.test(rel)) return false;
    return /\.(?:ts|tsx|mjs|cjs|js|jsx|md|json|html|css|txt)$/.test(extname(full).toLowerCase());
  })) {
    const rel = relative(nodDir, file).replaceAll('\\', '/');
    const text = await readFile(file, 'utf8').catch(() => '');
    text.split(/\r?\n/).forEach((line, index) => {
      if (SELF_NAME_PATTERN.test(line))
        fail(`${rel}:${index + 1}: the assistant calls itself Nod in "${line.trim().slice(0, 180)}"`);
    });
  }
}

// Installer script and the Chrome extension that ships with the app.
const installerFile = join(nodDir, 'desktop', 'scripts', 'windows-installer.nsi');
for (const file of [
  installerFile,
  join(packaged, 'resources', 'engine', 'extension', 'chrome', 'manifest.json'),
  join(packaged, 'resources', 'engine', 'extension', 'chrome', 'popup.html'),
  join(packaged, 'resources', 'engine', 'extension', 'chrome', 'popup.js'),
  join(packaged, 'resources', 'engine', 'extension', 'chrome', 'background.js'),
  join(packaged, 'resources', 'engine', 'extension', 'chrome', 'url-guard.js'),
  join(packaged, 'resources', 'engine', 'extension', 'chrome', 'sidepanel.html'),
  join(packaged, 'resources', 'engine', 'extension', 'chrome', 'sidepanel.js'),
  join(packaged, 'resources', 'engine', 'extension', 'chrome', 'sidepanel.css'),
  join(packaged, 'resources', 'engine', 'extension', 'chrome', 'icons', 'icon16.png'),
  join(packaged, 'resources', 'engine', 'extension', 'chrome', 'icons', 'icon-off-16.png'),
  join(packaged, 'resources', 'engine', 'extension', 'chrome', 'icons', 'icon-working-16.png'),
]) {
  if (!(await existing(file))) fail(`missing file: ${relative(nodDir, file).replaceAll('\\', '/')}`);
  else await checkFile(file);
}

// Licence files must ship in the built app and say that they were changed.
const licenceFiles = [
  join(engine, 'LICENSE'),
  join(engine, 'NOTICE'),
  join(engine, 'desktop', 'licenses', 'agent-desktop.md'),
  join(engine, 'desktop', 'licenses', 'postgresql.md'),
  join(engine, 'desktop', 'licenses', 'speech.md'),
  join(engine, 'desktop', 'licenses', 'workspace-tools.md'),
  join(engine, 'desktop', 'licenses', 'studio-tools.md'),
];
for (const file of licenceFiles) {
  const path = relative(nodDir, file).replaceAll('\\', '/');
  try {
    const content = await readFile(file, 'utf8');
    if (!content.trim()) fail(`empty licence file: ${path}`);
    if ((path.endsWith('/LICENSE') || path.endsWith('/NOTICE')) && !content.includes('Changed for My Agent')) {
      fail(`licence file has no change line: ${path}`);
    }
  } catch {
    fail(`missing licence file: ${path}`);
  }
}
const electronLicense = join(packaged, 'LICENSES.chromium.html');
if (!(await existing(electronLicense))) {
  fail(`missing licence file: ${relative(nodDir, electronLicense).replaceAll('\\', '/')}`);
}

// The work room image and its tools must ship the Persian OCR package, the pinned
// tools file, the read-only query script and their licence texts. Their files must
// not carry the old names either.
{
  const workspaceDockerfile = join(nodDir, 'Dockerfile.workspace');
  const dockerText = await readFile(workspaceDockerfile, 'utf8').catch(() => '');
  for (const needed of [
    'tesseract-ocr-fas',
    'workspace-tools.txt',
    '/opt/myagent-tools',
    'duckdb-query',
    'src/providers/docker/licenses/',
  ]) {
    if (!dockerText.includes(needed))
      fail(`Dockerfile.workspace is missing: ${needed}`);
  }
  const workspaceTools = join(nodDir, 'src', 'providers', 'docker', 'workspace-tools.txt');
  const toolsText = await readFile(workspaceTools, 'utf8').catch(() => '');
  for (const needed of ['markitdown==0.1.10', 'trafilatura==2.4.0', 'duckdb==2.0.1']) {
    if (!toolsText.includes(needed)) fail(`workspace-tools.txt is missing: ${needed}`);
  }
  for (const file of [
    workspaceDockerfile,
    join(nodDir, 'src', 'providers', 'docker', 'duckdb-query.py'),
    join(nodDir, 'src', 'providers', 'docker', 'workspace-tools.in'),
    join(nodDir, 'desktop', 'licenses', 'workspace-tools.md'),
  ]) {
    await checkFile(file);
  }
}

// The studio image and its fixed tools, fonts, models and licence texts must ship.
// U-2-Net replaces BiRefNet because the BiRefNet model needs more memory than the
// studio container limit; no BiRefNet file or name is shipped.
{
  const studioDockerfile = join(nodDir, 'Dockerfile.studio');
  const studioDockerText = await readFile(studioDockerfile, 'utf8').catch(() => '');
  for (const needed of [
    'studio-tools.txt',
    'studio-licenses/',
    '/opt/studio-tools',
    '/opt/studio-models/u2net.onnx',
    '8d10d2f3bb75ae3b6d527c77944fc5e7dcd94b29809d47a739a7a728a912b491',
    '/opt/studio-models/whisper',
    'faster-whisper-small',
  ]) {
    if (!studioDockerText.includes(needed))
      fail(`Dockerfile.studio is missing: ${needed}`);
  }
  for (const needed of [
    '/opt/hyperframes',
    'hyperframes',
    'chromium',
    'Vazirmatn',
    'NotoNastaliqUrdu',
    'FONTCONFIG_FILE=/opt/studio-fonts.conf',
    'studio-join',
    'studio-caption',
    'studio-text',
    'studio-cutout',
    'studio-enlarge',
    'studio-check',
    'hyperframes-studio',
  ]) {
    if (!studioDockerText.includes(needed))
      fail(`Dockerfile.studio is missing: ${needed}`);
  }
  if (/birefnet/i.test(studioDockerText))
    fail('Dockerfile.studio still mentions BiRefNet');
  const studioTools = join(nodDir, 'src', 'providers', 'docker', 'studio-tools.txt');
  const studioToolsText = await readFile(studioTools, 'utf8').catch(() => '');
  for (const needed of ['pillow==13.0.0', 'rembg==2.0.100', 'faster-whisper==1.2.1', 'scenedetect==0.7.4']) {
    if (!studioToolsText.includes(needed)) fail(`studio-tools.txt is missing: ${needed}`);
  }
  if (!studioToolsText.includes('--hash=sha256:')) fail('studio-tools.txt has no file hashes');
  const studioHyperframes = join(nodDir, 'src', 'providers', 'docker', 'studio-hyperframes-npm', 'package.json');
  const studioHyperframesText = await readFile(studioHyperframes, 'utf8').catch(() => '{}');
  let studioHyperframesVersion = '';
  try {
    studioHyperframesVersion = JSON.parse(studioHyperframesText)?.dependencies?.hyperframes || '';
  } catch {
    studioHyperframesVersion = '';
  }
  if (studioHyperframesVersion !== '0.10.84')
    fail('studio-hyperframes-npm/package.json does not pin HyperFrames 0.10.84');
  const studioLicenceFiles = [
    join(nodDir, 'src', 'providers', 'docker', 'studio-licenses', 'STUDIO-NOTES.md'),
    join(nodDir, 'src', 'providers', 'docker', 'studio-licenses', 'rembg.txt'),
    join(nodDir, 'src', 'providers', 'docker', 'studio-licenses', 'faster-whisper.txt'),
    join(nodDir, 'src', 'providers', 'docker', 'studio-licenses', 'whisper.txt'),
    join(nodDir, 'src', 'providers', 'docker', 'studio-licenses', 'scenedetect.txt'),
    join(nodDir, 'src', 'providers', 'docker', 'studio-licenses', 'vazirmatn-OFL.txt'),
    join(nodDir, 'src', 'providers', 'docker', 'studio-licenses', 'noto-nastaliq-OFL.txt'),
    join(nodDir, 'src', 'providers', 'docker', 'studio-licenses', 'u2net-LICENSE'),
    join(nodDir, 'src', 'providers', 'docker', 'studio-licenses', 'hyperframes-LICENSE'),
  ];
  for (const file of [
    studioDockerfile,
    join(nodDir, 'src', 'providers', 'docker', 'studio-common.py'),
    join(nodDir, 'src', 'providers', 'docker', 'studio-join.py'),
    join(nodDir, 'src', 'providers', 'docker', 'studio-caption.py'),
    join(nodDir, 'src', 'providers', 'docker', 'studio-text.py'),
    join(nodDir, 'src', 'providers', 'docker', 'studio-cutout.py'),
    join(nodDir, 'src', 'providers', 'docker', 'studio-enlarge.py'),
    join(nodDir, 'src', 'providers', 'docker', 'studio-check.py'),
    join(nodDir, 'src', 'providers', 'docker', 'studio-hyperframes'),
    studioTools,
    ...studioLicenceFiles,
    join(nodDir, 'desktop', 'licenses', 'studio-tools.md'),
  ]) {
    await checkFile(file);
  }
}

// Every local picture that a built page asks for must be packed next to that web app.
const PICTURE_EXTENSION = '(?:png|jpe?g|gif|webp|svg|ico|avif)';
const PICTURE_PATH = new RegExp(`\\.${PICTURE_EXTENSION}$`, 'i');
const ALL_QUOTED_PICTURES = new RegExp(
  `["'\u0060]((?:\\/|\\.{1,2}\\/)[^"'\u0060\\s$]*\\.${PICTURE_EXTENSION})["'\u0060]`,
  'g',
);
const ATTRIBUTE_PICTURES = new RegExp(
  `(?:src|href)\\s*=\\s*["']([^"']+\\.${PICTURE_EXTENSION})["']`,
  'gi',
);
const SRCSET_PICTURES = new RegExp(`srcset\\s*=\\s*["']([^"']+)["']`, 'gi');
const CSS_PICTURES = new RegExp(
  `url\\(\\s*["']?([^"')]+\\.${PICTURE_EXTENSION})["']?\\s*\\)`,
  'gi',
);

async function checkPackedPictures(root) {
  if (!(await existing(root))) return;
  const files = await collect(root, (full) =>
    ['.html', '.css', '.js', '.mjs'].includes(extname(full).toLowerCase()),
  );
  for (const file of files) {
    const text = await readFile(file, 'utf8');
    const extension = extname(file).toLowerCase();
    const references = [];
    if (extension === '.html' || extension === '.css') {
      for (const match of text.matchAll(ATTRIBUTE_PICTURES)) references.push(match[1]);
      for (const match of text.matchAll(CSS_PICTURES)) references.push(match[1]);
      for (const match of text.matchAll(SRCSET_PICTURES)) {
        for (const item of match[1].split(',')) {
          const value = item.trim().split(/\s+/)[0];
          if (value && PICTURE_PATH.test(value)) references.push(value);
        }
      }
    }
    if (extension === '.js' || extension === '.mjs' || extension === '.css') {
      for (const match of text.matchAll(ALL_QUOTED_PICTURES)) references.push(match[1]);
    }
    for (const reference of references) {
      if (
        !reference ||
        /^(?:data:|https?:|\/\/|#)/i.test(reference) ||
        reference.includes('${') ||
        reference.includes('\\\\')
      )
        continue;
      const clean = reference.split('#')[0].split('?')[0];
      const candidates = clean.startsWith('/')
        ? [join(root, clean.slice(1))]
        : [resolve(dirname(file), clean), join(root, clean)];
      let found = false;
      for (const candidate of candidates) {
        if (await existing(candidate)) {
          found = true;
          break;
        }
      }
      if (!found) {
        fail(
          `missing packed picture: ${relative(nodDir, file).replaceAll('\\', '/')} asks for ${reference} but ${relative(nodDir, root).replaceAll('\\', '/')} does not contain it`,
        );
      }
    }
  }
}

for (const webDir of [join(nodDir, 'dist', 'web'), join(packaged, 'resources', 'app', 'ui')]) {
  await checkPackedPictures(webDir);
}

// Installer shortcuts, icon and uninstall entry (TASK-2G items 5 and 6, TASK-2H item 3).
{
  const text = await readFile(installerFile, 'utf8').catch(() => '');
  const needed = [
    'CreateShortcut "$SMPROGRAMS\\My Agent.lnk" "$INSTDIR\\My Agent.exe" "" "$INSTDIR\\My Agent.ico" 0 SW_SHOWNORMAL "" "My Agent"',
    'CreateShortcut "$DESKTOP\\My Agent.lnk" "$INSTDIR\\My Agent.exe" "" "$INSTDIR\\My Agent.ico" 0 SW_SHOWNORMAL "" "My Agent"',
    "File \"/oname=$INSTDIR\\My Agent.ico\" \"${ICON}\"",
    "SHChangeNotify(i 0x8000000, i 0, p 0, p 0)",
    'icacls "$DESKTOP\\My Agent.lnk" /setintegritylevel Medium',
    "SHChangeNotify(i 0x2000, i 5, w \"$DESKTOP\\My Agent.lnk\", p 0)",
    '"DisplayIcon" "$INSTDIR\\My Agent.ico"',
    '"InstallLocation" "$INSTDIR"',
    '"EstimatedSize" $0',
  ];
  for (const item of needed) {
    if (!text.includes(item)) fail(`the installer is missing: ${item.slice(0, 120)}`);
  }
  const startMenu = text.indexOf('CreateShortcut "$SMPROGRAMS\\My Agent.lnk"');
  const runtimeCopy = text.indexOf('CopyFiles /SILENT');
  const keeper = text.indexOf('--register-keeper');
  if (startMenu < 0 || runtimeCopy < 0 || keeper < 0)
    fail('the installer is missing its shortcut, runtime copy or keeper step');
  else if (!(startMenu < runtimeCopy && startMenu < keeper))
    fail('the installer makes the shortcuts after the slow steps; make them first');
}

// No undefined names in our preload and main files (no-undef, TypeScript checker).
{
  const lintFiles = [];
  const preloadDir = join(nodDir, 'desktop', 'preload');
  for (const name of ['engine.cjs', 'index.cjs', 'my-apps-view.cjs', 'phone-code.cjs']) {
    if (await existing(join(preloadDir, name))) lintFiles.push(join(preloadDir, name));
  }
  const mainRoot = join(nodDir, 'desktop', 'main');
  for (const name of ['test-profile-hook.mjs', 'main.mjs']) {
    if (await existing(join(mainRoot, name))) lintFiles.push(join(mainRoot, name));
  }
  for (const part of await collect(join(mainRoot, 'myagent'), (full) => /\.(?:mjs|cjs|js)$/.test(extname(full)))) {
    lintFiles.push(part);
  }
  const typescriptPath = join(nodDir, 'node_modules', 'typescript');
  try {
    const require = createRequire(import.meta.url);
    const ts = require(typescriptPath);
    const program = ts.createProgram(lintFiles, {
      allowJs: true,
      checkJs: true,
      noEmit: true,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      skipLibCheck: true,
      strict: false,
      noImplicitAny: false,
      types: ['node'],
      typeRoots: [join(nodDir, 'node_modules', '@types')],
      allowImportingTsExtensions: true,
      resolveJsonModule: true,
    });
    const wanted = new Set(lintFiles.map((file) => resolve(file).toLowerCase()));
    for (const diagnostic of ts.getPreEmitDiagnostics(program)) {
      if (![2304, 2552, 2580].includes(diagnostic.code)) continue;
      const file = diagnostic.file ? resolve(diagnostic.file.fileName) : '';
      if (!wanted.has(file.toLowerCase())) continue;
      const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ');
      const where = diagnostic.file
        ? `${relative(nodDir, file).replaceAll('\\', '/')}:${diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start || 0).line + 1}`
        : '';
      fail(`undefined name in ${where}: ${message}`);
    }
  } catch (error) {
    fail(`could not run the undefined-name check: ${error.message}`);
  }
}

// The phone access and My apps parts must ship inside the packaged main process.
const myagentParts = [
  'phone-access.mjs',
  'phones.mjs',
  'gateway.mjs',
  'member-isolation.mjs',
  'shared-spaces-bridge.mjs',
  'tailscale.mjs',
  'connect-code.mjs',
  'my-apps-service.mjs',
  'my-apps-host.mjs',
  'my-apps-bridge.mjs',
  'my-apps-guards.mjs',
  'phone-code-page.mjs',
  'keeper.mjs',
  join('qr', 'qrcode.mjs'),
  'about.mjs',
  'media.mjs',
  'sync.mjs',
  'todos.mjs',
  'backup.mjs',
  'quick-bar.mjs',
  'search.mjs',
  'trust-health.mjs',
  'activity-hub.mjs',
  'meeting-notes.mjs',
  'computer-use-hybrid.mjs',
  'calm-prefs.mjs',
  'people-privacy.mjs',
  'access-timer.mjs',
  'langchain-bridge.mjs',
  'my-apps-versions.mjs',
  join('miniapps', 'server.mjs'),
];
for (const part of myagentParts) {
  if (!(await existing(join(mainDir, 'myagent', part)))) {
    fail(`missing packaged phone part: resources/app/main/myagent/${part.replaceAll('\\', '/')}`);
  }
}

// The test-profile page hook must exist only for test builds; a normal build ignores it.
const hookProbeEnv = {
  MY_AGENT_TEST_STANDIN: 'http://127.0.0.1:1',
  MY_AGENT_TEST_RESULT: 'pages-result.json',
};
const { testProfilePageHook } = await import(
  pathToFileURL(join(nodDir, 'desktop', 'main', 'test-profile-hook.mjs')).href
);
if (testProfilePageHook({ testProfile: false, env: hookProbeEnv }) !== null)
  fail('the test-profile page hook is not limited to test profiles');
if (testProfilePageHook({ testProfile: true, env: hookProbeEnv }) === null)
  fail('the test-profile page hook is missing');
const packagedPackage = JSON.parse(
  await readFile(join(packaged, 'resources', 'app', 'package.json'), 'utf8'),
);
if (packagedPackage.nodBuild?.testProfile === true)
  fail('the packaged app has testProfile turned on; build a normal package');

// The setup page runs from a fixed resource list. Every file it asks for must be
// packed in the setup UI and allowed by setupResource, and no other packed setup
// file may be served.
const { setupResource } = await import(
  pathToFileURL(join(nodDir, 'desktop', 'main', 'settings.mjs')).href
);
const setupUi = join(packaged, 'resources', 'app', 'ui');
const SETUP_EXTENSIONS = '(?:js|mjs|css|png|jpe?g|gif|webp|svg|ico|avif|woff2?|ttf|otf)';
function setupReferences(text) {
  const references = [];
  const attribute = new RegExp(
    `(?:src|href)\\s*=\\s*["']([^"']+\\.${SETUP_EXTENSIONS})["']`,
    'gi',
  );
  const url = new RegExp(`url\\(\\s*["']?([^"')]+\\.${SETUP_EXTENSIONS})["']?\\s*\\)`, 'gi');
  const quoted = new RegExp(
    `["'\u0060]((?:\\.{1,2}\\/|\\/)[^"'\u0060\\s$]*\\.${SETUP_EXTENSIONS})["'\u0060]`,
    'gi',
  );
  for (const match of text.matchAll(attribute)) references.push(match[1]);
  for (const match of text.matchAll(url)) references.push(match[1]);
  for (const match of text.matchAll(quoted)) references.push(match[1]);
  return references;
}
if (!(await existing(setupUi))) {
  fail('the packaged setup UI is missing; build the app first');
} else {
  for (const file of await collect(setupUi, (full) =>
    ['.html', '.js', '.mjs', '.css'].includes(extname(full).toLowerCase()),
  )) {
    const text = await readFile(file, 'utf8');
    for (const reference of setupReferences(text)) {
      if (!reference || /^(?:data:|https?:|\/\/|#)/i.test(reference) || reference.includes('\\'))
        continue;
      const clean = reference.split('#')[0].split('?')[0];
      const resolved = new URL(clean, `nod-setup://app/${basename(file)}`);
      if (resolved.protocol !== 'nod-setup:' || resolved.hostname !== 'app') {
        fail(`setup page asks for an unsupported resource: ${reference}`);
        continue;
      }
      const name = resolved.pathname.replace(/^\//, '');
      const allowed = setupResource(resolved.href);
      if (allowed !== name)
        fail(`setup page asks for ${reference}, but setupResource does not allow /${name}`);
      if (!(await existing(join(setupUi, name))))
        fail(`setup page asks for ${reference}, but the packaged setup UI has no ${name}`);
    }
  }
  for (const file of await collect(setupUi, () => true)) {
    const name = relative(setupUi, file).replaceAll('\\', '/');
    if (setupResource(`nod-setup://app/${name}`) !== name)
      fail(`packaged setup file is not allowed by setupResource: ${name}`);
  }
}

// The agent must never control My Agent itself, its test builds, or its dev app ids.
const ownComputerApps = [
  'My Agent',
  'My Agent.exe',
  'C:\\Users\\Ada\\AppData\\Local\\Programs\\MyAgent\\My Agent.exe',
  '/Applications/My Agent.app',
  'app.myagent.desktop',
  'app.myagent',
  'My Agent Setup Test',
  'My Agent Setup Test.exe',
  'C:\\Users\\Ada\\AppData\\Local\\Programs\\MyAgent Setup Test\\My Agent Setup Test.exe',
  'myagent setup test',
  'myagent.exe',
  'C:\\Users\\Ada\\AppData\\Local\\Programs\\MyAgent\\MyAgent.exe',
  'nod Setup Test',
  'nod-setup-test',
  'dev.nod.desktop.setup-test',
  'nod',
  'dev.nod.desktop',
  'io.n8n.Nod',
];
const ownComputerCheck = spawnSync(
  process.execPath,
  [
    '--no-warnings',
    '--experimental-transform-types',
    '--input-type=module',
    '-e',
    `import { computerAppRule } from './src/server/computer-use.ts';
const open = ${JSON.stringify(ownComputerApps)}.filter((app) => computerAppRule(app).kind !== 'blocked');
if (open.length) { console.error(open.join('; ')); process.exit(1); }`,
  ],
  { cwd: nodDir, encoding: 'utf8', timeout: 60_000 },
);
if (ownComputerCheck.error)
  fail(`could not check the computer-use app rules: ${ownComputerCheck.error.message}`);
else if (ownComputerCheck.status !== 0)
  fail(
    `computer use does not block My Agent itself: ${(ownComputerCheck.stderr || ownComputerCheck.stdout || 'unknown error').trim()}`,
  );

// Check every text and background pair, and every control border pair, in both themes.
function parseThemeColours(cssText) {
  const withoutComments = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
  const darkStart = withoutComments.search(/:root\[data-theme=['"]dark['"]\]/);
  if (darkStart < 0) return null;
  const lightText = withoutComments.slice(0, darkStart);
  const darkText = withoutComments.slice(darkStart);
  const readBlock = (block) => {
    const colours = new Map();
    for (const [, name, value] of block.matchAll(/--([\w-]+)\s*:\s*([^;]+);/g)) {
      colours.set(name, value.trim());
    }
    return colours;
  };
  return { light: readBlock(lightText), dark: readBlock(darkText) };
}

function resolveColour(colours, token) {
  let value = colours.get(token) ?? token;
  for (let depth = 0; depth < 8; depth++) {
    const match = /^var\(\s*--([\w-]+)\s*\)$/.exec(value);
    if (!match) break;
    value = colours.get(match[1]);
    if (!value) return null;
  }
  if (/^#[0-9a-f]{3}(?:[0-9a-f]{3})?$/i.test(value)) {
    let hex = value.slice(1);
    if (hex.length === 3) hex = hex.split('').map((part) => part + part).join('');
    return [0, 2, 4].map((start) => Number.parseInt(hex.slice(start, start + 2), 16));
  }
  return null;
}

function relativeLuminance([red, green, blue]) {
  const linear = [red, green, blue].map((channel) => {
    const value = channel / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

function contrastRatio(first, second) {
  const one = relativeLuminance(first);
  const two = relativeLuminance(second);
  return (Math.max(one, two) + 0.05) / (Math.min(one, two) + 0.05);
}

const TEXT_SURFACES = [
  'color-bg-page',
  'color-bg-sidebar',
  'color-bg-raised',
  'color-bg-overlay',
  'color-bg-subtle',
  'color-bg-strong',
  'control',
  'control-hover',
  'control-active',
  'input-background',
  'chat-sent',
  'accent-soft',
  'error-soft',
  'warning-soft',
  'success-soft',
  'selection',
];
const BORDER_SURFACES = [
  'color-bg-page',
  'color-bg-sidebar',
  'color-bg-raised',
  'color-bg-overlay',
  'color-bg-subtle',
  'control',
  'input-background',
];
const contrastPairs = [];
for (const foreground of [
  'color-text',
  'color-text-secondary',
  'color-text-tertiary',
  'color-text-placeholder',
  'color-base',
  'link',
  'link-hover',
  'accent',
]) {
  for (const background of TEXT_SURFACES) contrastPairs.push([foreground, background, 4.5]);
}
for (const foreground of ['control-foreground']) {
  for (const background of ['control', 'control-hover', 'control-active'])
    contrastPairs.push([foreground, background, 4.5]);
}
contrastPairs.push(
  ['chat-sent-foreground', 'chat-sent', 4.5],
  ['color-text-inverse', 'color-bg-inverse', 4.5],
);
for (const foreground of ['primary-foreground', 'on-solid']) {
  for (const background of [
    'primary',
    'primary-hover',
    'primary-pressed',
    'destructive',
    'destructive-hover',
  ])
    contrastPairs.push([foreground, background, 4.5]);
}
for (const foreground of ['destructive', 'error']) {
  for (const background of [
    'color-bg-page',
    'color-bg-raised',
    'color-bg-subtle',
    'error-soft',
    'control',
    'input-background',
    'chat-sent',
  ])
    contrastPairs.push([foreground, background, 4.5]);
}
for (const background of ['color-bg-page', 'color-bg-raised', 'color-bg-overlay', 'warning-soft', 'control', 'input-background'])
  contrastPairs.push(['warning', background, 4.5]);
for (const background of ['color-bg-page', 'color-bg-raised', 'color-bg-overlay', 'success-soft', 'control', 'input-background'])
  contrastPairs.push(['success', background, 4.5]);
for (const foreground of ['color-border', 'accent-border', 'ring', 'switch-off']) {
  for (const background of BORDER_SURFACES) contrastPairs.push([foreground, background, 3]);
}
contrastPairs.push(['switch-thumb', 'switch-off', 3]);
// The logo mark must be visible on the side menu and on the page in both themes.
for (const background of ['color-bg-sidebar', 'color-bg-page'])
  contrastPairs.push(['myagent-logo-mark', background, 3]);

for (const file of [join(appRoot, 'brand', 'brand.css'), join(appRoot, 'brand', 'brand-setup.css')]) {
  const name = relative(appRoot, file).replaceAll('\\', '/');
  const parsed = parseThemeColours(await readFile(file, 'utf8'));
  if (!parsed) {
    fail(`contrast: ${name} has no dark theme block`);
    continue;
  }
  for (const theme of ['light', 'dark']) {
    const colours = parsed[theme];
    for (const [foreground, background, minimum] of contrastPairs) {
      if (!colours.has(foreground) || !colours.has(background)) continue;
      const first = resolveColour(colours, foreground);
      const second = resolveColour(colours, background);
      if (!first || !second) {
        fail(`contrast: ${name} ${theme}: ${foreground} or ${background} is not a solid colour`);
        continue;
      }
      const ratio = contrastRatio(first, second);
      if (ratio < minimum) {
        fail(
          `contrast: ${name} ${theme}: ${foreground} on ${background} is ${ratio.toFixed(2)}:1, below ${minimum}:1`,
        );
      }
    }
  }
}

// Files in dist/ must not have a Low integrity label. The installer fails at
// start with "Error writing temporary file" when its folder is Low.
if (process.platform === 'win32') {
  const distDir = join(appRoot, 'dist');
  for (const file of await collect(distDir, () => true)) {
    const result = spawnSync('icacls', [file], { encoding: 'utf8', windowsHide: true });
    if (result.error) {
      fail(`could not read the integrity label of dist/${basename(file)}: ${result.error.message}`);
      continue;
    }
    if (/\\(?:Low|Untrusted) Mandatory Level/i.test(result.stdout || '')) {
      fail(
        `dist/${basename(file)} has a Low integrity label; run "node build.mjs dist" to set it to Medium`,
      );
    }
  }
}

if (failures.length) {
  console.error(`check: ${failures.length} problem(s):`);
  for (const item of failures) console.error(`  ${item}`);
  process.exit(1);
}
console.log(`check: passed (${exceptions.length} exception(s), ${reviewedAddresses.length} reviewed address(es))`);
