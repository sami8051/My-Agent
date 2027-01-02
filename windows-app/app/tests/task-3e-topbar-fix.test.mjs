// TASK-3E: desktop top bar fix. Verifies patch 51 is applied to bots.css and
// that the desktop chat header no longer floats over the conversation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appRoot, nodDir } from './helpers.mjs';

const patchFile = path.join(appRoot, 'rebrand', 'patches', '51-task-3e-topbar-fix.patch');
const patch53File = path.join(appRoot, 'rebrand', 'patches', '53-task-3g-global-titlebar.patch');
const read = (rel) => fs.readFileSync(path.join(nodDir(), rel), 'utf8');

function ruleBlock(css, selector) {
  const index = css.indexOf(selector);
  assert.ok(index >= 0, `missing selector: ${selector}`);
  const open = css.indexOf('{', index);
  const close = css.indexOf('}', open);
  return css.slice(open + 1, close);
}

test('patch 51 is an incremental CSS fix on bots.css', () => {
  assert.equal(fs.existsSync(patchFile), true, 'patch 51 must exist');
  const patchText = fs.readFileSync(patchFile, 'utf8');
  assert.equal(
    patchText.startsWith('diff --git a/src/web/components/bots.css b/src/web/components/bots.css\n'),
    true,
    'patch 51 must start with the bots.css diff',
  );
  for (const needed of [
    'position: relative;',
    'inset: auto;',
    'flex: none;',
    'height: 56px;',
    'padding: 6px calc(16px + var(--window-controls-width, 140px)) 6px 16px;',
    'display: flex;',
    'align-items: center;',
    'justify-content: center;',
    'background: var(--color-bg-page);',
    'border-bottom: 1px solid var(--color-border-secondary);',
    'pointer-events: auto;',
    '-webkit-app-region: drag;',
    '-webkit-app-region: no-drag;',
    'right: calc(16px + var(--window-controls-width, 140px));',
    'padding-top: 16px;',
    'mask-image: none;',
    'var(--desktop-titlebar-height)',
  ]) {
    assert.ok(patchText.includes(needed), `patch 51 is missing: ${needed}`);
  }
  const changedFiles = [...patchText.matchAll(/^diff --git a\/(\S+) b\/(\S+)$/gm)].map(
    (match) => match[1],
  );
  assert.deepEqual(
    changedFiles,
    ['src/web/components/bots.css', 'vite.config.ts'],
    'patch 51 changes bots.css and the chat bundle budget only',
  );
  assert.ok(
    patchText.includes("// Task 3E: +2 KB raw and +2 KB Brotli for the non-overlapping desktop chat top bar."),
    'patch 51 must explain the chat bundle budget change',
  );
  assert.ok(
    patchText.includes("await measure('chat', files, 1_816_000, 515_000);"),
    'patch 51 must raise the chat bundle budget for the added top bar CSS',
  );
  assert.equal(/\bTODO\b|\bFIXME\b/.test(patchText), false, 'patch 51 must have no TODO');
  assert.equal(/\bNod\b|\bn8n\b/.test(patchText), false, 'patch 51 must not carry old names');
});

test('desktop chat top is a non-overlapping 56px header bar clear of window controls', () => {
  const css = read('src/web/components/bots.css');

  const header = ruleBlock(
    css,
    ":root[data-desktop='true'] :is(.chat-route, .bot-chat-route) > .chat-top",
  );
  for (const declaration of [
    /position:\s*relative;/,
    /inset:\s*auto;/,
    /flex:\s*none;/,
    /height:\s*48px;/,
    /padding:\s*6px 16px;/,
    /display:\s*flex;/,
    /align-items:\s*center;/,
    /justify-content:\s*center;/,
    /background:\s*var\(--color-bg-page\);/,
    /border-bottom:\s*1px solid var\(--color-border-secondary\);/,
    /pointer-events:\s*auto;/,
    /-webkit-app-region:\s*drag;/,
  ]) {
    assert.match(header, declaration, `desktop .chat-top rule is missing ${declaration}`);
  }
  assert.equal(/position:\s*absolute/.test(header), false, 'desktop .chat-top must not float');
  assert.equal(
    /--window-controls-width/.test(header),
    false,
    'desktop .chat-top must not reserve window control space above the shell',
  );

  const tools = ruleBlock(css, ":root[data-desktop='true'] .chat-top-tools");
  assert.match(tools, /right:\s*16px;/);
  assert.equal(
    /--window-controls-width/.test(tools),
    false,
    'desktop .chat-top-tools must not reserve window control space above the shell',
  );
  assert.match(tools, /top:\s*50%;/);
  assert.match(tools, /transform:\s*translateY\(-50%\);/);

  const noDrag = ruleBlock(css, ":root[data-desktop='true'] :is(.chat-pill, .chat-top-tools)");
  assert.match(noDrag, /-webkit-app-region:\s*no-drag;/);

  // Old floating desktop placement and the masked, indented scroll area are gone.
  assert.equal(
    css.includes(":root[data-desktop='true'] .chat-top {"),
    false,
    'old floating .chat-top rule must be gone',
  );
  const scroll = ruleBlock(
    css,
    ":root[data-desktop='true'] .chat-surface .chat-page .conversation-scroll",
  );
  assert.match(scroll, /padding-top:\s*16px;/);
  assert.match(scroll, /mask-image:\s*none;/);
  assert.equal(/padding-top:\s*66px/.test(css), false, 'old 66px scroll padding must be gone');
  assert.match(
    ruleBlock(css, '.chat-surface .chat-page .conversation-scroll'),
    /mask-image:\s*linear-gradient/,
  );

  // The sidebar clears the titlebar and the + button sits in flow below it.
  const sidebar = ruleBlock(css, ":root[data-desktop='true'] .sidebar");
  assert.match(sidebar, /padding-top:\s*12px;/);
  const sidebarTop = ruleBlock(
    css,
    ":root[data-desktop='true'] .sidebar:not(.sidebar-rail) .bot-top",
  );
  assert.match(sidebarTop, /position:\s*static;/);
  assert.match(sidebarTop, /-webkit-app-region:\s*no-drag;/);
  assert.equal(/position:\s*absolute/.test(sidebarTop), false);
  assert.equal(/top:\s*8px/.test(sidebarTop), false);
});

test('patch 51 applies cleanly to the prepared bots.css in both directions', async () => {
  const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'task-3e-'));
  try {
    const target = path.join(tempDir, 'src', 'web', 'components', 'bots.css');
    const styleTarget = path.join(tempDir, 'src', 'web', 'styles.css');
    const pageTitleTarget = path.join(tempDir, 'src', 'web', 'components', 'page-title.css');
    const phonesTarget = path.join(tempDir, 'src', 'web', 'pages', 'phones.css');
    const viteTarget = path.join(tempDir, 'vite.config.ts');
    await fs.promises.mkdir(path.dirname(target), { recursive: true });
    await fs.promises.mkdir(path.dirname(phonesTarget), { recursive: true });
    await fs.promises.copyFile(path.join(nodDir(), 'src', 'web', 'components', 'bots.css'), target);
    await fs.promises.copyFile(path.join(nodDir(), 'src', 'web', 'styles.css'), styleTarget);
    await fs.promises.copyFile(
      path.join(nodDir(), 'src', 'web', 'components', 'page-title.css'),
      pageTitleTarget,
    );
    await fs.promises.copyFile(path.join(nodDir(), 'src', 'web', 'pages', 'phones.css'), phonesTarget);
    await fs.promises.copyFile(path.join(nodDir(), 'vite.config.ts'), viteTarget);
    const env = { ...process.env, GIT_CEILING_DIRECTORIES: path.dirname(tempDir) };
    assert.equal(fs.existsSync(patch53File), true, 'patch 53 must exist above patch 51');
    const reverse53 = spawnSync(
      'git',
      ['-c', 'core.autocrlf=false', 'apply', '--whitespace=nowarn', '--reverse', patch53File],
      { cwd: tempDir, encoding: 'utf8', env },
    );
    assert.equal(
      reverse53.status,
      0,
      `patch 53 must reverse-apply cleanly to the prepared bots.css: ${reverse53.stderr}`,
    );
    const reverse = spawnSync(
      'git',
      ['-c', 'core.autocrlf=false', 'apply', '--whitespace=nowarn', '--reverse', patchFile],
      {
        cwd: tempDir,
        encoding: 'utf8',
        env,
      },
    );
    assert.equal(
      reverse.status,
      0,
      `patch 51 must reverse-apply cleanly to bots.css and vite.config.ts: ${reverse.stderr}`,
    );
    const base = await fs.promises.readFile(target, 'utf8');
    assert.ok(
      base.includes(":root[data-desktop='true'] .chat-top {"),
      'the base keeps the old desktop .chat-top rule',
    );
    assert.ok(base.includes('padding-top: 66px;'), 'the base keeps the old desktop scroll padding');
    const baseVite = await fs.promises.readFile(viteTarget, 'utf8');
    assert.ok(
      baseVite.includes("await measure('chat', files, 1_814_000, 513_000);"),
      'the base keeps the old chat bundle budget',
    );
    const forward = spawnSync(
      'git',
      ['-c', 'core.autocrlf=false', 'apply', '--check', '--whitespace=nowarn', patchFile],
      { cwd: tempDir, encoding: 'utf8', env },
    );
    assert.equal(
      forward.status,
      0,
      `patch 51 must apply cleanly to the base files: ${forward.stderr}`,
    );
    const reapply = spawnSync(
      'git',
      ['-c', 'core.autocrlf=false', 'apply', '--whitespace=nowarn', patchFile],
      { cwd: tempDir, encoding: 'utf8', env },
    );
    assert.equal(reapply.status, 0, `patch 51 must reapply cleanly: ${reapply.stderr}`);
    const check53 = spawnSync(
      'git',
      ['-c', 'core.autocrlf=false', 'apply', '--check', '--whitespace=nowarn', patch53File],
      { cwd: tempDir, encoding: 'utf8', env },
    );
    assert.equal(
      check53.status,
      0,
      `patch 53 must apply cleanly above patch 51: ${check53.stderr}`,
    );
    const apply53 = spawnSync(
      'git',
      ['-c', 'core.autocrlf=false', 'apply', '--whitespace=nowarn', patch53File],
      { cwd: tempDir, encoding: 'utf8', env },
    );
    assert.equal(apply53.status, 0, `patch 53 must reapply cleanly: ${apply53.stderr}`);
    assert.equal(
      await fs.promises.readFile(target, 'utf8'),
      await fs.promises.readFile(path.join(nodDir(), 'src', 'web', 'components', 'bots.css'), 'utf8'),
      'the prepared bots.css must match patches 51 and 53 applied to the base',
    );
    assert.equal(
      await fs.promises.readFile(styleTarget, 'utf8'),
      await fs.promises.readFile(path.join(nodDir(), 'src', 'web', 'styles.css'), 'utf8'),
      'the prepared styles.css must match patch 53 applied to the base',
    );
    assert.equal(
      await fs.promises.readFile(pageTitleTarget, 'utf8'),
      await fs.promises.readFile(
        path.join(nodDir(), 'src', 'web', 'components', 'page-title.css'),
        'utf8',
      ),
      'the prepared page-title.css must match patch 53 applied to the base',
    );
    assert.equal(
      await fs.promises.readFile(phonesTarget, 'utf8'),
      await fs.promises.readFile(path.join(nodDir(), 'src', 'web', 'pages', 'phones.css'), 'utf8'),
      'the prepared phones.css must match patch 53 applied to the base',
    );
    assert.equal(
      await fs.promises.readFile(viteTarget, 'utf8'),
      await fs.promises.readFile(path.join(nodDir(), 'vite.config.ts'), 'utf8'),
      'the prepared vite.config.ts must match patch 51 applied to the base',
    );
  } finally {
    await fs.promises.rm(tempDir, { recursive: true, force: true });
  }
});
