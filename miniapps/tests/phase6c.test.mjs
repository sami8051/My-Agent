import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startServer, VALID_HTML } from './helpers.mjs';

const NEW_DEFAULT = ['feed', 'todo', 'goals', 'library', 'ideas'];

async function request(srv, urlPath, options) {
  return srv.request(urlPath, options);
}

test('TASK-6B: both layout migrations run once and count the layout revision up', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'phase6c-migrate-'));
  try {
    const fresh = await startServer({ dir });
    try {
      const layout = await request(fresh, '/api/layout?builtins=2');
      assert.equal(layout.status, 200, layout.text);
      assert.equal(layout.body.revision, 1);
      assert.deepEqual(layout.body.tabs, NEW_DEFAULT);
      assert.deepEqual(layout.body.hidden, []);
    } finally {
      await fresh.stop();
    }

    // The old default becomes the new default once, with the layout revision counted up.
    const db = new DatabaseSync(path.join(dir, 'my-apps.db'));
    db.prepare('UPDATE state SET layout = ?, layout_revision = 1 WHERE id = 1')
      .run(JSON.stringify({ tabs: ['feed', 'ideas', 'goals', 'library'], hidden: [] }));
    db.close();
    const migrated = await startServer({ dir });
    try {
      const full = await request(migrated, '/api/layout?builtins=2');
      assert.equal(full.body.revision, 2, 'the migration counts the layout revision up');
      assert.deepEqual(full.body.tabs, NEW_DEFAULT);
      const oldPhone = await request(migrated, '/api/layout');
      assert.equal(oldPhone.body.revision, 2);
      assert.deepEqual(oldPhone.body.tabs, ['feed', 'goals', 'library', 'ideas']);
    } finally {
      await migrated.stop();
    }
    const again = await startServer({ dir });
    try {
      const full = await request(again, '/api/layout?builtins=2');
      assert.equal(full.body.revision, 2, 'the migration runs once');
      assert.deepEqual(full.body.tabs, NEW_DEFAULT);
    } finally {
      await again.stop();
    }

    // Any other stored layout keeps its order and gets todo at the end.
    const db2 = new DatabaseSync(path.join(dir, 'my-apps.db'));
    db2.prepare('UPDATE state SET layout = ?, layout_revision = 5 WHERE id = 1')
      .run(JSON.stringify({ tabs: ['goals', 'feed'], hidden: [] }));
    db2.close();
    const custom = await startServer({ dir });
    try {
      const full = await request(custom, '/api/layout?builtins=2');
      assert.equal(full.body.revision, 6);
      assert.deepEqual(full.body.tabs, ['goals', 'feed', 'todo']);
    } finally {
      await custom.stop();
    }
    const customAgain = await startServer({ dir });
    try {
      const full = await request(customAgain, '/api/layout?builtins=2');
      assert.equal(full.body.revision, 6, 'the custom migration runs once');
      assert.deepEqual(full.body.tabs, ['goals', 'feed', 'todo']);
    } finally {
      await customAgain.stop();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('TASK-6B: an old 1.4.x phone reads and writes layouts without todo and keeps its place', async () => {
  const srv = await startServer();
  try {
    const oldRead = await request(srv, '/api/layout');
    assert.equal(oldRead.status, 200, oldRead.text);
    assert.deepEqual(oldRead.body.tabs, ['feed', 'goals', 'library', 'ideas']);
    const newRead = await request(srv, '/api/layout?builtins=2');
    assert.deepEqual(newRead.body.tabs, NEW_DEFAULT);
    assert.equal((await request(srv, '/api/layout?builtins=1')).body.tabs.includes('todo'), false);

    const put = await request(srv, '/api/layout', {
      method: 'PUT',
      body: { revision: oldRead.body.revision, tabs: ['ideas', 'feed'], hidden: [] },
    });
    assert.equal(put.status, 200, put.text);
    assert.deepEqual(put.body.tabs, ['ideas', 'feed'], 'the old phone gets its own layout back without todo');
    assert.equal(put.body.tabs.includes('todo'), false);
    assert.equal(put.body.revision, 2);
    const stored = await request(srv, '/api/layout?builtins=2');
    assert.deepEqual(stored.body.tabs, ['ideas', 'todo', 'feed'], 'todo keeps the place where it stood');

    const withTodo = await request(srv, '/api/layout', {
      method: 'PUT',
      body: { revision: put.body.revision, tabs: ['feed', 'todo'], hidden: [] },
    });
    assert.equal(withTodo.status, 400, 'an old phone cannot send todo');
  } finally {
    await srv.cleanup();
  }
});

test('TASK-6B: the new phone asks with builtins=2 and must name every built-in entry once', async () => {
  const srv = await startServer();
  try {
    const read = await request(srv, '/api/layout?builtins=2');
    assert.equal(read.status, 200, read.text);
    assert.deepEqual(read.body.tabs, NEW_DEFAULT);
    const missing = await request(srv, '/api/layout?builtins=2', {
      method: 'PUT',
      body: { revision: read.body.revision, tabs: ['feed', 'todo', 'goals', 'library'], hidden: [] },
    });
    assert.equal(missing.status, 400, missing.text);
    assert.ok(missing.body.error.includes('todo'), missing.body.error);
    const duplicate = await request(srv, '/api/layout?builtins=2', {
      method: 'PUT',
      body: { revision: read.body.revision, tabs: ['feed', 'todo', 'todo', 'goals', 'library', 'ideas'], hidden: [] },
    });
    assert.equal(duplicate.status, 400);
    const ordered = ['ideas', 'feed', 'todo', 'goals', 'library'];
    const put = await request(srv, '/api/layout?builtins=2', {
      method: 'PUT',
      body: { revision: read.body.revision, tabs: ordered, hidden: [] },
    });
    assert.equal(put.status, 200, put.text);
    assert.deepEqual(put.body.tabs, ordered);
    assert.equal(put.body.revision, 2);
    const oldRead = await request(srv, '/api/layout');
    assert.deepEqual(oldRead.body.tabs, ['ideas', 'feed', 'goals', 'library']);
    assert.deepEqual((await request(srv, '/api/layout?builtins=2')).body.tabs, ordered);
  } finally {
    await srv.cleanup();
  }
});

test('TASK-6B: layout_get and app_place know todo ("To do")', async () => {
  const srv = await startServer();
  try {
    const tools = await srv.mcp({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    const byName = Object.fromEntries(tools.body.result.tools.map((one) => [one.name, one]));
    assert.ok(byName.layout_get.description.includes('To do'), byName.layout_get.description);
    assert.ok(byName.app_place.description.includes('To do'), byName.app_place.description);
    const start = await srv.tool('layout_get', {});
    assert.equal(start.isError, false, start.text);
    assert.ok(start.data.tabs.includes('todo'), JSON.stringify(start.data.tabs));

    const created = await srv.tool('app_create', {
      name: 'Todo layout app', icon: '📦', description: 'layout', html: VALID_HTML,
    });
    assert.equal(created.isError, false, created.text);
    const appId = created.data.app.id;
    const placed = await srv.tool('app_place', { appId, place: 'tab', position: 2 });
    assert.equal(placed.isError, false, placed.text);
    assert.equal(placed.data.tabs[0], 'feed');
    assert.equal(placed.data.tabs[1], `app:${appId}`);
    assert.equal(placed.data.tabs[2], 'todo');
    const hidden = await srv.tool('app_place', { appId, place: 'hidden' });
    assert.equal(hidden.isError, false, hidden.text);
    assert.equal(hidden.data.tabs.includes(`app:${appId}`), false);
    assert.ok(hidden.data.tabs.includes('todo'), 'todo stays after an app moves');
  } finally {
    await srv.cleanup();
  }
});
