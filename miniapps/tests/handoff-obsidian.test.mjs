// TASK-08: Chat Handoffs (#2160) and the Obsidian / local Markdown vault connector (#2330).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startServer, MCP_KEY } from './helpers.mjs';
import { resolveVaultPath, readNote, writeNote, searchNotes, MAX_NOTE_BYTES } from '../src/obsidian.mjs';

function makeTemp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function putRule(server, fromChatId, toChatId, policy) {
  const res = await server.request('/api/handoffs/rules', {
    method: 'PUT',
    body: { fromChatId, toChatId, policy },
  });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.body.rule.policy, policy);
  return res.body.rule;
}

test('handoff rules: deny by default, ask, allow, approve/deny, trace and SQLite rows', async () => {
  const srv = await startServer();
  try {
    const rulesEmpty = await srv.tool('handoff_rules_list', {});
    assert.equal(rulesEmpty.isError, false, rulesEmpty.text);
    assert.deepEqual(rulesEmpty.data.rules, []);

    // A pair with no rule is denied by default, and the handover is never the owner's own word.
    const first = await srv.tool('handoff_request', {
      fromChatId: 'chat-a', toChatId: 'chat-b', summary: 'Please finish the report',
    });
    assert.equal(first.isError, false, first.text);
    assert.equal(first.data.status, 'denied');
    assert.equal(first.data.countsAsOwnerWord, false);
    assert.equal(first.data.origin, 'chat_handoff');
    assert.equal(first.data.depth, 1);
    assert.equal(typeof first.data.handoffId, 'string');
    assert.equal(typeof first.data.chainId, 'string');
    assert.equal(first.data.trace.length, 1);
    assert.equal(first.data.trace[0].fromChatId, 'chat-a');
    assert.equal(first.data.trace[0].toChatId, 'chat-b');
    assert.equal(first.data.trace[0].status, 'denied');
    assert.equal(first.data.trace[0].countsAsOwnerWord, false);
    assert.equal(first.data.trace[0].origin, 'chat_handoff');
    assert.equal(first.data.trace[0].depth, 1);

    // Owner authentication and methods on the handoff routes.
    assert.equal((await srv.request('/api/handoffs', { key: MCP_KEY })).status, 403);
    assert.equal((await srv.request('/api/handoffs', { key: null })).status, 401);
    assert.equal((await srv.request('/api/handoffs', { method: 'POST', body: {} })).status, 405);
    assert.equal((await srv.request('/api/handoffs/rules', { method: 'GET' })).status, 405);

    // Bad rule bodies are refused.
    for (const bad of [
      {},
      { fromChatId: 'chat-a', toChatId: 'chat-b' },
      { fromChatId: 'chat-a', toChatId: 'chat-b', policy: 'maybe' },
      { fromChatId: 'chat-a', toChatId: 'chat-a', policy: 'allow' },
      { fromChatId: 'chat-a', toChatId: 'chat-b', policy: 'allow', extra: 1 },
    ]) {
      const res = await srv.request('/api/handoffs/rules', { method: 'PUT', body: bad });
      assert.equal(res.status, 400, JSON.stringify(bad));
    }

    // ask: waits for the owner, then approve makes it allowed but still not the owner's own word.
    await putRule(srv, 'chat-a', 'chat-b', 'ask');
    const asked = await srv.tool('handoff_request', {
      fromChatId: 'chat-a', toChatId: 'chat-b', summary: 'Hand over the draft',
    });
    assert.equal(asked.isError, false, asked.text);
    assert.equal(asked.data.status, 'pending_approval');
    assert.equal(asked.data.countsAsOwnerWord, false);
    const approved = await srv.request(`/api/handoffs/${asked.data.handoffId}/approve`, { method: 'POST', body: {} });
    assert.equal(approved.status, 200, approved.text);
    assert.equal(approved.body.handoff.status, 'allowed');
    assert.equal(approved.body.handoff.countsAsOwnerWord, false);
    assert.equal(approved.body.handoff.origin, 'chat_handoff');
    assert.equal(typeof approved.body.handoff.decidedAt, 'string');
    const approveAgain = await srv.request(`/api/handoffs/${asked.data.handoffId}/approve`, { method: 'POST', body: {} });
    assert.equal(approveAgain.status, 409);

    // deny answers pending_approval -> denied.
    const askedTwo = await srv.tool('handoff_request', {
      fromChatId: 'chat-a', toChatId: 'chat-b', summary: 'Another draft',
    });
    assert.equal(askedTwo.data.status, 'pending_approval');
    const denied = await srv.request(`/api/handoffs/${askedTwo.data.handoffId}/deny`, { method: 'POST' });
    assert.equal(denied.status, 200, denied.text);
    assert.equal(denied.body.handoff.status, 'denied');
    assert.equal(denied.body.handoff.countsAsOwnerWord, false);
    assert.equal((await srv.request('/api/handoffs/not-a-handoff/approve', { method: 'POST' })).status, 404);
    assert.equal((await srv.request('/api/handoffs', { method: 'POST', body: {} })).status, 405);

    // allow: no approval step.
    await putRule(srv, 'chat-c', 'chat-d', 'allow');
    const allowed = await srv.tool('handoff_request', {
      fromChatId: 'chat-c', toChatId: 'chat-d', summary: 'Continue the plan',
    });
    assert.equal(allowed.isError, false, allowed.text);
    assert.equal(allowed.data.status, 'allowed');
    assert.equal(allowed.data.countsAsOwnerWord, false);
    const approveAllowed = await srv.request(`/api/handoffs/${allowed.data.handoffId}/approve`, { method: 'POST' });
    assert.equal(approveAllowed.status, 409, 'an allowed handoff is not waiting for approval');

    // A rule can be changed (upsert), and a deny rule refuses.
    await putRule(srv, 'chat-c', 'chat-d', 'deny');
    const blocked = await srv.tool('handoff_request', {
      fromChatId: 'chat-c', toChatId: 'chat-d', summary: 'No more of that',
    });
    assert.equal(blocked.isError, false, blocked.text);
    assert.equal(blocked.data.status, 'denied');

    // Rules list over MCP.
    const rules = await srv.tool('handoff_rules_list', {});
    assert.equal(rules.isError, false, rules.text);
    const byPair = Object.fromEntries(rules.data.rules.map((rule) => [`${rule.fromChatId}->${rule.toChatId}`, rule.policy]));
    assert.equal(byPair['chat-a->chat-b'], 'ask');
    assert.equal(byPair['chat-c->chat-d'], 'deny');
    assert.ok(rules.data.rules.every((rule) => typeof rule.updatedAt === 'string'));

    // Trace over MCP: one chain and the recent group view.
    const chain = await srv.tool('handoff_trace', { chainId: asked.data.chainId });
    assert.equal(chain.isError, false, chain.text);
    assert.equal(chain.data.count, 1);
    assert.equal(chain.data.steps[0].status, 'allowed');
    assert.equal(chain.data.steps[0].handoffId, asked.data.handoffId);
    const recent = await srv.tool('handoff_trace', {});
    assert.equal(recent.isError, false, recent.text);
    assert.ok(recent.data.chains.length >= 3);
    const firstChain = recent.data.chains.find((one) => one.chainId === first.data.chainId);
    assert.ok(firstChain, 'the first chain is in the recent view');
    assert.equal(firstChain.steps[0].fromChatId, 'chat-a');
    assert.equal(firstChain.steps[0].toChatId, 'chat-b');
    assert.equal(firstChain.countsAsOwnerWord, false);
    for (const bad of [{ limit: 0 }, { limit: 101 }, { limit: 1.5 }, { extra: 1 }, { chainId: 5 }]) {
      assert.equal((await srv.tool('handoff_trace', bad)).isError, true, JSON.stringify(bad));
    }

    // Bad handoff_request input is refused.
    for (const bad of [
      {},
      { fromChatId: 'x', toChatId: 'y' },
      { fromChatId: 'x', toChatId: 'x', summary: 'self' },
      { fromChatId: 'x', toChatId: 'y', summary: '' },
      { fromChatId: 'x', toChatId: 'y', summary: 'x'.repeat(2001) },
      { fromChatId: 'x', toChatId: 'y', summary: 'ok', depth: 0 },
      { fromChatId: 'x', toChatId: 'y', summary: 'ok', depth: 6 },
      { fromChatId: 'x', toChatId: 'y', summary: 'ok', depth: 1.5 },
      { fromChatId: 'x', toChatId: 'y', summary: 'ok', extra: 1 },
    ]) {
      assert.equal((await srv.tool('handoff_request', bad)).isError, true, JSON.stringify(bad));
    }
    assert.equal((await srv.tool('handoff_rules_list', { extra: 1 })).isError, true);

    // HTTP GET /api/handoffs returns the rules and recent traces.
    const overview = await srv.request('/api/handoffs');
    assert.equal(overview.status, 200, overview.text);
    assert.ok(overview.body.rules.some((rule) => rule.fromChatId === 'chat-c' && rule.policy === 'deny'));
    assert.ok(Array.isArray(overview.body.chains) && overview.body.chains.length >= 3);

    // One handoff stays waiting for the owner.
    const stillWaiting = await srv.tool('handoff_request', {
      fromChatId: 'chat-a', toChatId: 'chat-b', summary: 'Waiting for a yes',
    });
    assert.equal(stillWaiting.data.status, 'pending_approval');

    // Everything is stored in SQLite on the shared store.db, and never as the owner's own word.
    const db = new DatabaseSync(srv.dataFile);
    try {
      const ruleRow = db.prepare("SELECT policy FROM handoff_rules WHERE from_chat_id = 'chat-c' AND to_chat_id = 'chat-d'").get();
      assert.equal(ruleRow.policy, 'deny');
      const runs = db.prepare('SELECT status, origin, counts_as_owner_word FROM handoff_runs').all();
      assert.ok(runs.length >= 4);
      assert.ok(runs.every((row) => row.origin === 'chat_handoff' && row.counts_as_owner_word === 0));
      assert.ok(runs.some((row) => row.status === 'allowed'));
      assert.ok(runs.some((row) => row.status === 'pending_approval'));
      assert.ok(runs.some((row) => row.status === 'denied'));
    } finally {
      db.close();
    }
  } finally {
    await srv.cleanup();
  }
});

test('handoff chain: at most 5 steps in a row, no loops and no self handover', async () => {
  const srv = await startServer();
  try {
    for (let i = 1; i <= 6; i += 1) {
      await putRule(srv, `deep-${i}`, `deep-${i + 1}`, 'allow');
    }
    const chainId = 'deep-chain-1';
    let last = null;
    for (let i = 1; i <= 5; i += 1) {
      const step = await srv.tool('handoff_request', {
        fromChatId: `deep-${i}`, toChatId: `deep-${i + 1}`, summary: `step ${i}`, chainId,
      });
      assert.equal(step.isError, false, step.text);
      assert.equal(step.data.status, 'allowed');
      assert.equal(step.data.depth, i);
      assert.equal(step.data.trace.length, i);
      last = step;
    }
    assert.equal(last.data.trace.length, 5);

    // Step 6 in the same chain is refused: at most 5 steps in a row.
    const tooDeep = await srv.tool('handoff_request', {
      fromChatId: 'deep-6', toChatId: 'deep-7', summary: 'step 6', chainId,
    });
    assert.equal(tooDeep.isError, true);
    assert.match(tooDeep.text, /at most 5 steps/);
    const tooDeepFresh = await srv.tool('handoff_request', {
      fromChatId: 'deep-6', toChatId: 'deep-7', summary: 'step 6 again', depth: 6,
    });
    assert.equal(tooDeepFresh.isError, true);
    assert.match(tooDeepFresh.text, /at most 5 steps/);

    const trace = await srv.tool('handoff_trace', { chainId });
    assert.equal(trace.isError, false, trace.text);
    assert.equal(trace.data.count, 5);
    assert.equal(trace.data.total, 5);
    assert.deepEqual(trace.data.steps.map((step) => step.depth), [1, 2, 3, 4, 5]);
    const limited = await srv.tool('handoff_trace', { chainId, limit: 2 });
    assert.equal(limited.isError, false, limited.text);
    assert.equal(limited.data.steps.length, 2);
    assert.equal(limited.data.total, 5);
    const db = new DatabaseSync(srv.dataFile);
    try {
      const count = db.prepare('SELECT COUNT(*) AS n FROM handoff_runs WHERE chain_id = ?').get(chainId).n;
      assert.equal(count, 5, 'the refused step 6 is not stored');
    } finally {
      db.close();
    }

    // A loop back to a chat already in the chain is refused and not stored.
    await putRule(srv, 'loop-a', 'loop-b', 'allow');
    await putRule(srv, 'loop-b', 'loop-a', 'allow');
    const loopChain = 'loop-chain-1';
    const firstLoop = await srv.tool('handoff_request', {
      fromChatId: 'loop-a', toChatId: 'loop-b', summary: 'start', chainId: loopChain,
    });
    assert.equal(firstLoop.isError, false, firstLoop.text);
    assert.equal(firstLoop.data.depth, 1);
    const loop = await srv.tool('handoff_request', {
      fromChatId: 'loop-b', toChatId: 'loop-a', summary: 'go back', chainId: loopChain,
    });
    assert.equal(loop.isError, true);
    assert.match(loop.text, /loop/);
    const loopTrace = await srv.tool('handoff_trace', { chainId: loopChain });
    assert.equal(loopTrace.data.count, 1);
    assert.equal(loopTrace.data.steps[0].toChatId, 'loop-b');

    // A chat cannot hand work to itself.
    const self = await srv.tool('handoff_request', {
      fromChatId: 'same-chat', toChatId: 'same-chat', summary: 'me',
    });
    assert.equal(self.isError, true);
    assert.match(self.text, /itself/);
  } finally {
    await srv.cleanup();
  }
});

test('M3: an existing chain requires continuity from the last chat', async () => {
  const srv = await startServer();
  try {
    for (const [from, to] of [
      ['cont-a', 'cont-b'], ['cont-c', 'cont-d'], ['cont-b', 'cont-d'], ['cont-a', 'cont-e'],
    ]) {
      await putRule(srv, from, to, 'allow');
    }
    const chainId = 'continuity-chain-1';
    const first = await srv.tool('handoff_request', {
      fromChatId: 'cont-a', toChatId: 'cont-b', summary: 'first step', chainId,
    });
    assert.equal(first.isError, false, first.text);
    assert.equal(first.data.depth, 1);

    // An unrelated chat cannot append to an existing chain.
    const spliced = await srv.tool('handoff_request', {
      fromChatId: 'cont-c', toChatId: 'cont-d', summary: 'spliced step', chainId,
    });
    assert.equal(spliced.isError, true);
    assert.match(spliced.text, /chain continuity/i);

    // A chat already in the chain but not the last one is also refused.
    const fromChainStart = await srv.tool('handoff_request', {
      fromChatId: 'cont-a', toChatId: 'cont-e', summary: 'restart from start', chainId,
    });
    assert.equal(fromChainStart.isError, true);
    assert.match(fromChainStart.text, /chain continuity/i);

    const traceAfterRefusal = await srv.tool('handoff_trace', { chainId });
    assert.equal(traceAfterRefusal.isError, false, traceAfterRefusal.text);
    assert.equal(traceAfterRefusal.data.count, 1, 'refused steps are not stored');

    // The last chat can continue the chain.
    const next = await srv.tool('handoff_request', {
      fromChatId: 'cont-b', toChatId: 'cont-d', summary: 'second step', chainId,
    });
    assert.equal(next.isError, false, next.text);
    assert.equal(next.data.depth, 2);
    assert.equal(next.data.trace.length, 2);
  } finally {
    await srv.cleanup();
  }
});

test('handoff rules and trace stay in SQLite across a restart', async () => {
  const dir = makeTemp('handoff-restart-');
  let srv = await startServer({ dir });
  let handoffId = '';
  try {
    await putRule(srv, 'persist-a', 'persist-b', 'ask');
    const asked = await srv.tool('handoff_request', {
      fromChatId: 'persist-a', toChatId: 'persist-b', summary: 'keep this',
    });
    assert.equal(asked.isError, false, asked.text);
    handoffId = asked.data.handoffId;
    const approved = await srv.request(`/api/handoffs/${handoffId}/approve`, { method: 'POST' });
    assert.equal(approved.status, 200, approved.text);
    await srv.stop();
    srv = await startServer({ dir });
    const rules = await srv.tool('handoff_rules_list', {});
    assert.equal(rules.isError, false, rules.text);
    assert.equal(rules.data.rules.some((rule) => (
      rule.fromChatId === 'persist-a' && rule.toChatId === 'persist-b' && rule.policy === 'ask'
    )), true);
    const trace = await srv.tool('handoff_trace', {});
    assert.equal(trace.isError, false, trace.text);
    assert.ok(trace.data.chains.some((chain) => chain.steps.some((step) => (
      step.handoffId === handoffId && step.status === 'allowed' && step.countsAsOwnerWord === false
    ))));
  } finally {
    await srv.cleanup();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('obsidian vault helpers: path confinement, hidden folders, links, read/write/search', () => {
  const vault = makeTemp('obsidian-vault-');
  const outside = makeTemp('obsidian-outside-');
  const linkPath = path.join(vault, 'escape-link');
  try {
    fs.mkdirSync(path.join(vault, 'notes'), { recursive: true });
    fs.mkdirSync(path.join(vault, '.obsidian'), { recursive: true });
    fs.writeFileSync(path.join(vault, 'notes', 'hello.md'), 'Hello World\nMoon light\n', 'utf8');
    fs.writeFileSync(path.join(vault, 'notes', 'plain.txt'), 'Hello text file\n', 'utf8');
    fs.writeFileSync(path.join(vault, '.obsidian', 'app.md'), 'Hidden config note\n', 'utf8');
    fs.writeFileSync(path.join(vault, '.env'), 'SECRET=1\n', 'utf8');
    fs.writeFileSync(path.join(vault, '.env.md'), 'Hidden dot note\n', 'utf8');
    fs.writeFileSync(path.join(outside, 'secret.md'), 'Outside secret\n', 'utf8');
    fs.symlinkSync(outside, linkPath, process.platform === 'win32' ? 'junction' : 'dir');

    // A normal note resolves to a path inside the vault.
    const root = fs.realpathSync(vault);
    assert.equal(resolveVaultPath(vault, 'notes/hello.md'), path.join(root, 'notes', 'hello.md'));

    // Traversal, absolute paths, drive letters, UNC paths, null bytes, hidden files,
    // non-.md files, backslashes and link escapes are all refused.
    const badPaths = [
      '../outside.md',
      'notes/../../outside.md',
      '/etc/passwd.md',
      'C:/note.md',
      'C:\\note.md',
      '//server/share/note.md',
      '\\\\server\\share\\note.md',
      'notes\\hello.md',
      'notes/hello.txt',
      'notes/hello.md/',
      '.obsidian/app.md',
      '.git/config.md',
      '.env',
      '.env.md',
      'notes/./hello.md',
      'notes//hello.md',
      'notes/\u0000evil.md',
      'escape-link/secret.md',
      // M5: Windows reserved device names and segments ending in a dot or space.
      'CON.md',
      'con.md',
      'NUL.md',
      'PRN.md',
      'AUX.md',
      'COM1.md',
      'LPT1.md',
      'CON.notes.md',
      'sub/PRN.md',
      'sub/NUL.md',
      'notes./hello.md',
      'notes /hello.md',
      'folder/COM9.md',
    ];
    for (const bad of badPaths) {
      assert.throws(() => resolveVaultPath(vault, bad), undefined, `resolveVaultPath must refuse ${JSON.stringify(bad)}`);
      assert.throws(() => readNote(vault, bad), undefined, `readNote must refuse ${JSON.stringify(bad)}`);
      assert.throws(() => writeNote(vault, bad, 'x', { mode: 'create' }), undefined, `writeNote must refuse ${JSON.stringify(bad)}`);
    }
    assert.throws(() => resolveVaultPath(vault, 5));
    assert.throws(() => resolveVaultPath(path.join(vault, 'missing'), 'notes/hello.md'));
    assert.throws(() => readNote(vault, 'notes/missing.md'), /not found/i);

    // Search finds by title and content, presses on hidden or non-.md files, and follows no link out.
    const both = searchNotes(vault, 'hello');
    assert.equal(both.count, 1);
    assert.equal(both.results[0].path, 'notes/hello.md');
    assert.equal(both.results[0].title, 'hello');
    assert.equal(both.results[0].match, 'both');
    assert.ok(both.results[0].snippet.includes('Hello World'));
    const byContent = searchNotes(vault, 'moon');
    assert.equal(byContent.count, 1);
    assert.equal(byContent.results[0].match, 'content');
    assert.ok(byContent.results[0].snippet.includes('Moon light'));
    assert.equal(searchNotes(vault, 'outside secret').count, 0, 'a link out of the vault is never searched');
    assert.equal(searchNotes(vault, 'plain').count, 0, 'non-.md files are not searched');
    assert.equal(searchNotes(vault, 'hidden').count, 0, 'hidden files and folders are not searched');
    for (const bad of [{ query: '' }, { query: 5 }, { query: 'x'.repeat(201) }, { query: 'hello', limit: 0 }, { query: 'hello', limit: 51 }]) {
      assert.throws(() => searchNotes(vault, bad.query, { limit: bad.limit ?? 20 }));
    }

    // Read and write: create refuses to replace a note; append keeps old text and creates missing notes.
    const created = writeNote(vault, 'notes/new.md', 'First line\n', { mode: 'create' });
    assert.deepEqual(created, { path: 'notes/new.md', mode: 'create', size: 11, created: true });
    assert.throws(() => writeNote(vault, 'notes/new.md', 'Replace\n', { mode: 'create' }), /already exists/);
    assert.equal(readNote(vault, 'notes/new.md').content, 'First line\n', 'a refused create changes nothing');
    const appended = writeNote(vault, 'notes/new.md', 'Second line\n', { mode: 'append' });
    assert.equal(appended.created, false);
    assert.equal(appended.size, 23);
    const readBack = readNote(vault, 'notes/new.md');
    assert.equal(readBack.content, 'First line\nSecond line\n');
    assert.equal(readBack.title, 'new');
    assert.equal(readBack.size, 23);
    const appendedNew = writeNote(vault, 'notes/added.md', 'Fresh\n', { mode: 'append' });
    assert.equal(appendedNew.created, true);
    assert.equal(readNote(vault, 'notes/added.md').content, 'Fresh\n');
    const nested = writeNote(vault, 'deep/nested/dir/note.md', 'Nested\n', { mode: 'create' });
    assert.equal(nested.created, true);
    assert.equal(readNote(vault, 'deep/nested/dir/note.md').content, 'Nested\n');

    // Size limit: 512 KB for a note.
    assert.throws(() => writeNote(vault, 'notes/huge.md', 'x'.repeat(MAX_NOTE_BYTES + 1), { mode: 'create' }), /512 KB/);
    fs.writeFileSync(path.join(vault, 'big.md'), 'x'.repeat(MAX_NOTE_BYTES + 1), 'utf8');
    assert.throws(() => readNote(vault, 'big.md'), /512 KB/);
    assert.equal(searchNotes(vault, 'xxxx').results.some((one) => one.path === 'big.md'), false);
    assert.throws(() => writeNote(vault, 'notes/new.md', 'x', { mode: 'overwrite' }), /create or append/);
    assert.throws(() => writeNote(vault, 'notes/text.mdx', 'x', { mode: 'create' }));

    // Search is bounded to 50 results.
    const many = path.join(vault, 'many');
    fs.mkdirSync(many, { recursive: true });
    for (let i = 0; i < 55; i += 1) {
      fs.writeFileSync(path.join(many, `n${String(i).padStart(2, '0')}.md`), 'needle in the haystack\n', 'utf8');
    }
    const capped = searchNotes(vault, 'needle', { limit: 50 });
    assert.equal(capped.count, 50);
    assert.equal(capped.truncated, true);
    const defaultLimit = searchNotes(vault, 'needle');
    assert.equal(defaultLimit.count, 20);
    assert.equal(defaultLimit.truncated, true);
  } finally {
    fs.rmSync(vault, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test('obsidian HTTP settings and MCP tools: off by default, then search, read, write and append', async () => {
  const vault = makeTemp('obsidian-srv-vault-');
  fs.mkdirSync(path.join(vault, 'notes'), { recursive: true });
  fs.mkdirSync(path.join(vault, 'archive'), { recursive: true });
  fs.writeFileSync(path.join(vault, 'notes', 'idea.md'), 'Buy apples and milk\n', 'utf8');
  fs.writeFileSync(path.join(vault, 'archive', 'todo.md'), 'Water the plants\n', 'utf8');
  const srv = await startServer();
  try {
    const initial = await srv.request('/api/obsidian/settings');
    assert.equal(initial.status, 200, initial.text);
    assert.deepEqual(initial.body, { enabled: false, vaultPath: null });

    // Disabled by default: every MCP Obsidian tool refuses.
    for (const [name, args] of [
      ['obsidian_search', { query: 'apples' }],
      ['obsidian_read', { path: 'notes/idea.md' }],
      ['obsidian_write', { path: 'notes/new.md', content: 'x' }],
    ]) {
      const res = await srv.tool(name, args);
      assert.equal(res.isError, true, `${name} must refuse while Obsidian is off`);
      assert.match(res.text, /off/i);
    }

    // Owner auth and methods on the settings route.
    assert.equal((await srv.request('/api/obsidian/settings', { key: MCP_KEY })).status, 403);
    assert.equal((await srv.request('/api/obsidian/settings', { key: null })).status, 401);
    assert.equal((await srv.request('/api/obsidian/settings', { method: 'POST', body: {} })).status, 405);
    assert.equal((await srv.request('/api/obsidian/other')).status, 404);

    // Bad settings bodies are refused and change nothing.
    const aFile = path.join(vault, 'notes', 'idea.md');
    for (const bad of [
      {},
      { enabled: 'yes' },
      { enabled: true },
      { enabled: true, vaultPath: 'relative/vault' },
      { enabled: true, vaultPath: path.join(vault, 'does-not-exist') },
      { enabled: false, vaultPath: aFile },
      { enabled: false, vaultPath: 5 },
      { enabled: false, vaultPath: `${vault}\u0000x` },
      { enabled: true, vaultPath: vault, extra: 1 },
    ]) {
      const res = await srv.request('/api/obsidian/settings', { method: 'PATCH', body: bad });
      assert.equal(res.status, 400, JSON.stringify(bad));
    }
    assert.deepEqual((await srv.request('/api/obsidian/settings')).body, { enabled: false, vaultPath: null });

    // Turn it on with a real vault folder.
    const enabled = await srv.request('/api/obsidian/settings', {
      method: 'PATCH', body: { enabled: true, vaultPath: vault },
    });
    assert.equal(enabled.status, 200, enabled.text);
    assert.equal(enabled.body.enabled, true);
    assert.equal(enabled.body.vaultPath, path.resolve(vault));

    // Search by content and by title.
    const found = await srv.tool('obsidian_search', { query: 'APPLES' });
    assert.equal(found.isError, false, found.text);
    assert.equal(found.data.count, 1);
    assert.equal(found.data.results[0].path, 'notes/idea.md');
    assert.equal(found.data.results[0].title, 'idea');
    assert.equal(found.data.results[0].match, 'content');
    assert.ok(found.data.results[0].snippet.includes('Buy apples and milk'));
    const byTitle = await srv.tool('obsidian_search', { query: 'todo', limit: 1 });
    assert.equal(byTitle.isError, false, byTitle.text);
    assert.equal(byTitle.data.count, 1);
    assert.equal(byTitle.data.results[0].path, 'archive/todo.md');
    assert.equal(byTitle.data.results[0].match, 'title');

    // Read a note and refuse escapes.
    const read = await srv.tool('obsidian_read', { path: 'notes/idea.md' });
    assert.equal(read.isError, false, read.text);
    assert.equal(read.data.path, 'notes/idea.md');
    assert.equal(read.data.title, 'idea');
    assert.equal(read.data.content, 'Buy apples and milk\n');
    for (const bad of ['../idea.md', '.obsidian/app.md', 'notes/idea.txt', 'C:/idea.md', 'notes/missing.md']) {
      assert.equal((await srv.tool('obsidian_read', { path: bad })).isError, true, bad);
    }

    // Write create, refuse overwrite, then append without deleting text.
    const wrote = await srv.tool('obsidian_write', { path: 'notes/created.md', content: 'Made by the test\n' });
    assert.equal(wrote.isError, false, wrote.text);
    assert.equal(wrote.data.created, true);
    assert.equal(wrote.data.path, 'notes/created.md');
    const replace = await srv.tool('obsidian_write', { path: 'notes/created.md', content: 'Overwrite\n' });
    assert.equal(replace.isError, true);
    assert.match(replace.text, /already exists/);
    const appended = await srv.tool('obsidian_write', { path: 'notes/created.md', content: 'More text\n', mode: 'append' });
    assert.equal(appended.isError, false, appended.text);
    assert.equal(appended.data.created, false);
    const afterAppend = await srv.tool('obsidian_read', { path: 'notes/created.md' });
    assert.equal(afterAppend.data.content, 'Made by the test\nMore text\n');

    // Bad tool input is refused.
    for (const [name, args] of [
      ['obsidian_search', {}],
      ['obsidian_search', { query: '' }],
      ['obsidian_search', { query: 'apples', limit: 0 }],
      ['obsidian_search', { query: 'apples', limit: 51 }],
      ['obsidian_search', { query: 'apples', extra: 1 }],
      ['obsidian_read', {}],
      ['obsidian_read', { path: 5 }],
      ['obsidian_read', { path: 'notes/idea.md', extra: 1 }],
      ['obsidian_write', { path: 'notes/a.md' }],
      ['obsidian_write', { content: 'x' }],
      ['obsidian_write', { path: '../a.md', content: 'x' }],
      ['obsidian_write', { path: '.obsidian/a.md', content: 'x' }],
      ['obsidian_write', { path: 'notes/a.md', content: 'x', mode: 'overwrite' }],
      ['obsidian_write', { path: 'notes/a.md', content: 'x'.repeat(MAX_NOTE_BYTES + 1) }],
      ['obsidian_write', { path: 'notes/a.md', content: 'x', extra: 1 }],
    ]) {
      assert.equal((await srv.tool(name, args)).isError, true, `${name} must refuse ${JSON.stringify(args).slice(0, 90)}`);
    }

    // The setting is in SQLite.
    const db = new DatabaseSync(srv.dataFile);
    try {
      const row = db.prepare('SELECT enabled, vault_path FROM obsidian_settings WHERE id = 1').get();
      assert.equal(row.enabled, 1);
      assert.equal(row.vault_path, path.resolve(vault));
    } finally {
      db.close();
    }

    // Turn it off again: the tools refuse, and turning it back on keeps the folder.
    const off = await srv.request('/api/obsidian/settings', { method: 'PATCH', body: { enabled: false } });
    assert.equal(off.status, 200, off.text);
    assert.deepEqual(off.body, { enabled: false, vaultPath: path.resolve(vault) });
    assert.equal((await srv.tool('obsidian_search', { query: 'apples' })).isError, true);
    const onAgain = await srv.request('/api/obsidian/settings', { method: 'PATCH', body: { enabled: true } });
    assert.equal(onAgain.status, 200, onAgain.text);
    assert.equal(onAgain.body.enabled, true);
    assert.equal((await srv.tool('obsidian_search', { query: 'apples' })).isError, false);
  } finally {
    await srv.cleanup();
    fs.rmSync(vault, { recursive: true, force: true });
  }
});

test('obsidian settings and notes stay in the vault folder across a restart', async () => {
  const dir = makeTemp('obsidian-restart-');
  const vault = makeTemp('obsidian-restart-vault-');
  fs.writeFileSync(path.join(vault, 'keep.md'), 'Remember the restart\n', 'utf8');
  let srv = await startServer({ dir });
  try {
    const saved = await srv.request('/api/obsidian/settings', {
      method: 'PATCH', body: { enabled: true, vaultPath: vault },
    });
    assert.equal(saved.status, 200, saved.text);
    const wrote = await srv.tool('obsidian_write', { path: 'from-test.md', content: 'Still here after restart\n' });
    assert.equal(wrote.isError, false, wrote.text);
    await srv.stop();

    const db = new DatabaseSync(path.join(dir, 'my-apps.db'));
    try {
      const table = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'obsidian_settings'").get();
      assert.ok(table, 'the obsidian_settings table exists');
      const row = db.prepare('SELECT enabled, vault_path FROM obsidian_settings WHERE id = 1').get();
      assert.equal(row.enabled, 1);
      assert.equal(row.vault_path, path.resolve(vault));
    } finally {
      db.close();
    }

    srv = await startServer({ dir });
    const settings = await srv.request('/api/obsidian/settings');
    assert.equal(settings.status, 200, settings.text);
    assert.deepEqual(settings.body, { enabled: true, vaultPath: path.resolve(vault) });
    const found = await srv.tool('obsidian_search', { query: 'restart' });
    assert.equal(found.isError, false, found.text);
    assert.equal(found.data.count, 2);
    const paths = found.data.results.map((one) => one.path).sort();
    assert.deepEqual(paths, ['from-test.md', 'keep.md']);
    const read = await srv.tool('obsidian_read', { path: 'keep.md' });
    assert.equal(read.data.content, 'Remember the restart\n');
  } finally {
    await srv.cleanup();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(vault, { recursive: true, force: true });
  }
});
