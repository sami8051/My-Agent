// TASK-3G: dedicated opaque 48px desktop titlebar above .app-shell.
// Verifies patch 53 applies cleanly and that the prepared CSS keeps the
// titlebar, app shell, workspace, page header and phones page non-overlapping.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appRoot, nodDir } from './helpers.mjs';

const patchFile = path.join(
  appRoot,
  'rebrand',
  'patches',
  '53-task-3g-global-titlebar.patch',
);
const read = (rel) => fs.readFileSync(path.join(nodDir(), rel), 'utf8');

function ruleBlock(css, selector) {
  const index = css.indexOf(selector);
  assert.ok(index >= 0, `missing selector: ${selector}`);
  const open = css.indexOf('{', index);
  const close = css.indexOf('}', open);
  return css.slice(open + 1, close);
}

test('patch 53 is a CSS layout fix for a dedicated desktop titlebar', () => {
  assert.equal(fs.existsSync(patchFile), true, 'patch 53 must exist');
  const patchText = fs.readFileSync(patchFile, 'utf8');
  for (const needed of [
    ":root[data-desktop='true'] .app-shell",
    'height: calc(100dvh - var(--desktop-titlebar-height));',
    'margin-top: 0;',
    ":root[data-desktop='true'] .desktop-titlebar",
    'background: var(--color-bg-page);',
    'border-bottom: 1px solid var(--color-border-secondary);',
    'z-index: 40;',
    ":root[data-desktop='true'] .main-workspace",
    'padding-top: 0;',
    'overflow: hidden;',
  ]) {
    assert.ok(patchText.includes(needed), `patch 53 is missing: ${needed}`);
  }
  const addedLines = patchText
    .split('\n')
    .filter((line) => line.startsWith('+'))
    .join('\n');
  assert.equal(
    addedLines.includes('margin-top: calc(-1 * var(--desktop-titlebar-height));'),
    false,
    'patch 53 must remove the negative app-shell pull-up',
  );
  const changedFiles = [...patchText.matchAll(/^diff --git a\/(\S+) b\/(\S+)$/gm)].map(
    (match) => match[1],
  );
  assert.deepEqual(
    changedFiles,
    [
      'src/web/components/bots.css',
      'src/web/components/page-title.css',
      'src/web/pages/phones.css',
      'src/web/styles.css',
    ],
    'patch 53 changes only the desktop layout CSS files',
  );
  assert.equal(/\bTODO\b|\bFIXME\b/.test(patchText), false, 'patch 53 must have no TODO');
  assert.equal(/\bNod\b|\bn8n\b/.test(patchText), false, 'patch 53 must not carry old names');
});

test('desktop titlebar is opaque and the app shell starts below it', () => {
  const styles = read('src/web/styles.css');

  const titlebar = ruleBlock(styles, ":root[data-desktop='true'] .desktop-titlebar");
  assert.match(titlebar, /background:\s*var\(--color-bg-page\);/);
  assert.match(titlebar, /border-bottom:\s*1px solid var\(--color-border-secondary\);/);
  assert.match(titlebar, /z-index:\s*40;/);

  const shell = ruleBlock(styles, ":root[data-desktop='true'] .app-shell");
  assert.match(shell, /height:\s*calc\(100dvh - var\(--desktop-titlebar-height\)\);/);
  assert.match(shell, /margin-top:\s*0;/);
  assert.equal(
    /margin-top:\s*-/.test(shell),
    false,
    'desktop .app-shell must not pull up under the titlebar',
  );
  assert.equal(
    styles.includes('margin-top: calc(-1 * var(--desktop-titlebar-height));'),
    false,
    'old negative app-shell margin must be gone',
  );

  const workspace = ruleBlock(styles, ":root[data-desktop='true'] .main-workspace");
  assert.match(workspace, /padding-top:\s*0;/);
  assert.equal(
    styles.includes(
      ":root[data-desktop='true'] .main-workspace {\n  padding-top: var(--desktop-titlebar-height);\n}",
    ),
    false,
    'old .main-workspace titlebar padding hack must be gone',
  );

  assert.match(
    styles,
    /:root\[data-desktop='true'\] body \{\n  padding-top: var\(--desktop-titlebar-height\);\n\}/,
  );
  const rootOverflow = ruleBlock(styles, ":root[data-desktop='true'] {");
  assert.match(rootOverflow, /--desktop-titlebar-height:\s*48px;/);
  assert.match(
    styles,
    /:root\[data-desktop='true'\],\n:root\[data-desktop='true'\] body \{\n  overflow: hidden;\n\}/,
    'desktop html and body must hide the outer scrollbar',
  );
});

test('desktop pages, headers and chat top sit cleanly below the titlebar', () => {
  const bots = read('src/web/components/bots.css');
  const sidebar = ruleBlock(bots, ":root[data-desktop='true'] .sidebar");
  assert.match(sidebar, /padding-top:\s*12px;/);
  assert.equal(
    /var\(--desktop-titlebar-height\)/.test(sidebar),
    false,
    'desktop sidebar must not add titlebar padding inside the shell',
  );

  const chatTop = ruleBlock(
    bots,
    ":root[data-desktop='true'] :is(.chat-route, .bot-chat-route) > .chat-top",
  );
  assert.match(chatTop, /position:\s*relative;/);
  assert.match(chatTop, /height:\s*48px;/);
  assert.match(chatTop, /padding:\s*6px 16px;/);
  assert.equal(
    /--window-controls-width/.test(chatTop),
    false,
    'desktop .chat-top must not offset window controls',
  );
  const tools = ruleBlock(bots, ":root[data-desktop='true'] .chat-top-tools");
  assert.match(tools, /right:\s*16px;/);
  assert.equal(/--window-controls-width/.test(tools), false);

  const pageTitle = read('src/web/components/page-title.css');
  assert.equal(
    /:root\[data-desktop='true'\] \.page-header[^{]*\{[^}]*--window-controls-width/.test(
      pageTitle,
    ),
    false,
    'desktop page header must not reserve window control space',
  );
  assert.equal(
    pageTitle.includes(":root[data-desktop='true'] .page-header.is-large {"),
    false,
    'desktop large page header padding hack must be gone',
  );
  const pageHeader = ruleBlock(pageTitle, ":root[data-desktop='true'] .page-header");
  assert.match(pageHeader, /z-index:\s*21;/);

  const phones = read('src/web/pages/phones.css');
  const phonesPage = ruleBlock(
    phones,
    '.content-page.secondary-page.ma-phones-page',
  );
  assert.match(phonesPage, /padding-top:\s*24px;/);
});

test('patch 53 applies cleanly to the prepared CSS in both directions', async () => {
  const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'task-3g-'));
  try {
    const files = [
      'src/web/styles.css',
      'src/web/components/bots.css',
      'src/web/components/page-title.css',
      'src/web/pages/phones.css',
    ];
    for (const rel of files) {
      const target = path.join(tempDir, rel);
      await fs.promises.mkdir(path.dirname(target), { recursive: true });
      await fs.promises.copyFile(path.join(nodDir(), rel), target);
    }
    const env = { ...process.env, GIT_CEILING_DIRECTORIES: path.dirname(tempDir) };
    const reverse = spawnSync(
      'git',
      ['-c', 'core.autocrlf=false', 'apply', '--whitespace=nowarn', '--reverse', patchFile],
      { cwd: tempDir, encoding: 'utf8', env },
    );
    assert.equal(
      reverse.status,
      0,
      `patch 53 must reverse-apply cleanly to the prepared CSS: ${reverse.stderr}`,
    );
    const baseStyles = await fs.promises.readFile(
      path.join(tempDir, 'src', 'web', 'styles.css'),
      'utf8',
    );
    assert.ok(
      baseStyles.includes('margin-top: calc(-1 * var(--desktop-titlebar-height));'),
      'the base keeps the negative app-shell pull-up',
    );
    assert.ok(
      baseStyles.includes('padding-top: var(--desktop-titlebar-height);\n}'),
      'the base keeps the workspace titlebar padding hack',
    );
    const forwardCheck = spawnSync(
      'git',
      ['-c', 'core.autocrlf=false', 'apply', '--check', '--whitespace=nowarn', patchFile],
      { cwd: tempDir, encoding: 'utf8', env },
    );
    assert.equal(
      forwardCheck.status,
      0,
      `patch 53 must apply cleanly to the base CSS: ${forwardCheck.stderr}`,
    );
    const apply = spawnSync(
      'git',
      ['-c', 'core.autocrlf=false', 'apply', '--whitespace=nowarn', patchFile],
      { cwd: tempDir, encoding: 'utf8', env },
    );
    assert.equal(apply.status, 0, `patch 53 must reapply cleanly: ${apply.stderr}`);
    for (const rel of files) {
      assert.equal(
        await fs.promises.readFile(path.join(tempDir, rel), 'utf8'),
        await fs.promises.readFile(path.join(nodDir(), rel), 'utf8'),
        `the prepared ${rel} must match patch 53 applied to the base`,
      );
    }
  } finally {
    await fs.promises.rm(tempDir, { recursive: true, force: true });
  }
});
