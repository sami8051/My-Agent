// Task 29: Computer Use Audit Log (7-day screenshot retention) and Learn by watching skill recorder.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer, MCP_KEY } from './helpers.mjs';
import {
  COMPUTER_MEDIA_RETENTION_DAYS,
  MAX_TEACH_DURATION_MS,
  MAX_TEACH_STEPS,
  REDACTED_PASSWORD_STEP,
  sanitizeRecordedSteps,
  compileTaughtSkill,
  createComputerAuditService,
} from '../src/computer-audit.mjs';

const DAY_MS = 24 * 60 * 60 * 1000;

test('constants match the task: 7 days retention, 10 minutes, 200 steps', () => {
  assert.equal(COMPUTER_MEDIA_RETENTION_DAYS, 7);
  assert.equal(MAX_TEACH_DURATION_MS, 10 * 60_000);
  assert.equal(MAX_TEACH_STEPS, 200);
});

test('sanitizeRecordedSteps strips password fields and their screenshots', () => {
  const result = sanitizeRecordedSteps([
    { action: 'click', app: 'Browser', target: 'Sign in', text: 'Sign in' },
    { action: 'type', app: 'Browser', target: 'Password', text: 'hunter2-secret', fieldType: 'password', isPasswordField: true, screenshot: 'shot-password' },
    { action: 'type', app: 'Browser', target: 'API key', text: 'sk-secret-key', screenshot: 'shot-key' },
  ], 5000);
  assert.equal(result.truncated, false);
  assert.equal(result.steps.length, 3);
  assert.equal(result.steps[0].text, 'Sign in');
  assert.equal(result.steps[0].isPasswordField, false);
  assert.equal(result.steps[1].text, REDACTED_PASSWORD_STEP);
  assert.equal(result.steps[1].isPasswordField, true);
  assert.equal(result.steps[1].fieldType, 'password');
  assert.equal(result.steps[1].screenshot, null);
  assert.equal(result.steps[2].text, REDACTED_PASSWORD_STEP);
  assert.equal(result.steps[2].screenshot, null);
  const text = JSON.stringify(result);
  assert.equal(text.includes('hunter2-secret'), false);
  assert.equal(text.includes('sk-secret-key'), false);
  assert.equal(text.includes('shot-password'), false);
  assert.equal(text.includes('shot-key'), false);
});

test('sanitizeRecordedSteps caps the session at 10 minutes and 200 steps with warnings', () => {
  const timed = Array.from({ length: 8 }, (_, i) => ({ action: 'click', atMs: i * 2 * 60_000, text: `step ${i}` }));
  const long = sanitizeRecordedSteps(timed, 14 * 60_000);
  assert.equal(long.durationMs, MAX_TEACH_DURATION_MS);
  assert.equal(long.truncated, true);
  assert.ok(long.warnings.length > 0);
  assert.equal(long.steps.every((step) => step.action === 'click'), true);
  assert.ok(long.steps.length < timed.length, 'steps after 10 minutes are cut');

  const untimed = Array.from({ length: 10 }, (_, i) => ({ action: 'click', text: `step ${i}` }));
  const cut = sanitizeRecordedSteps(untimed, 20 * 60_000);
  assert.equal(cut.durationMs, MAX_TEACH_DURATION_MS);
  assert.equal(cut.truncated, true);
  assert.equal(cut.steps.length, 5);
  assert.ok(cut.warnings.some((line) => line.includes('10 minutes')));

  const many = Array.from({ length: 250 }, (_, i) => ({ action: 'click', text: `step ${i}` }));
  const capped = sanitizeRecordedSteps(many, 1000);
  assert.equal(capped.steps.length, MAX_TEACH_STEPS);
  assert.equal(capped.truncated, true);
  assert.ok(capped.warnings.some((line) => line.includes('200')));
  assert.equal(capped.steps[199].index, 200);
});

test('compileTaughtSkill makes editable Markdown with every step and safety notes', () => {
  const compiled = compileTaughtSkill({
    name: 'Open the login page',
    description: 'Shows the owner how to log in safely.',
    steps: [
      { action: 'open', app: 'Browser', target: 'example.com', text: 'example.com' },
      { action: 'type', app: 'Browser', target: 'Password', text: 'top-secret-password', isPasswordField: true, screenshot: 'shot-1' },
      { action: 'click', app: 'Browser', target: 'Sign in' },
    ],
  });
  assert.equal(compiled.name, 'Open the login page');
  assert.ok(compiled.markdown.startsWith('# Open the login page'));
  assert.ok(compiled.markdown.includes('Shows the owner how to log in safely.'));
  assert.ok(compiled.markdown.includes('## Steps'));
  assert.ok(compiled.markdown.includes('1. **open** in Browser on "example.com"'));
  assert.ok(compiled.markdown.includes('2. **type** in Browser on "Password"'));
  assert.ok(compiled.markdown.includes(REDACTED_PASSWORD_STEP));
  assert.ok(compiled.markdown.includes('3. **click** in Browser on "Sign in"'));
  assert.ok(compiled.markdown.includes('## Safety'));
  assert.ok(compiled.markdown.includes('Sending, paying, deleting and publishing still ask the owner for approval'));
  assert.ok(compiled.markdown.includes('Password steps are always typed by the owner by hand'));
  assert.equal(compiled.markdown.includes('top-secret-password'), false);
  assert.equal(JSON.stringify(compiled.steps).includes('top-secret-password'), false);
  assert.equal(JSON.stringify(compiled.steps).includes('shot-1'), false);
});

test('audit log store strips password screenshots, keeps metadata and prunes after 7 days', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const service = createComputerAuditService(db);
    const now = Date.parse('2027-01-01T00:00:00.000Z');
    const normal = service.recordAudit({
      app: 'Files',
      action: 'delete',
      summary: 'Moved old.txt to Trash',
      approvedBy: 'owner',
      hasScreenshot: true,
      screenshotId: 'shot-normal',
      at: new Date(now + 30 * DAY_MS).toISOString(),
    }, now - 8 * DAY_MS);
    assert.equal(normal.at, new Date(now - 8 * DAY_MS).toISOString(), 'caller at is ignored');
    assert.equal(normal.hasScreenshot, true);
    assert.equal(normal.screenshotId, 'shot-normal');
    assert.equal(normal.isPasswordField, false);

    const secret = service.recordAudit({
      app: 'Browser',
      action: 'type',
      summary: 'Password field',
      hasScreenshot: true,
      screenshotId: 'shot-secret',
      isPasswordField: true,
    }, now - 10 * DAY_MS);
    assert.equal(secret.isPasswordField, true);
    assert.equal(secret.hasScreenshot, false);
    assert.equal(secret.screenshotId, null);

    const inferred = service.recordAudit({
      app: 'Browser',
      action: 'type',
      summary: 'ENTER (secret field)',
      hasScreenshot: true,
      screenshotId: 'shot-inferred',
      at: new Date(now - 9 * DAY_MS).toISOString(),
    }, now - 1 * DAY_MS);
    assert.equal(inferred.isPasswordField, true);
    assert.equal(inferred.hasScreenshot, false);
    assert.equal(inferred.screenshotId, null);

    const recent = service.recordAudit({
      app: 'Files',
      action: 'open',
      hasScreenshot: true,
      screenshotId: 'shot-recent',
    }, now);

    const before = service.listAudit({ limit: 10 });
    assert.equal(before.length, 4);

    const cleared = service.pruneExpiredScreenshots(now);
    assert.equal(cleared, 1, 'only the 8-day-old screenshot is cleared');
    const after = service.listAudit({ limit: 10 });
    const keptNormal = after.find((one) => one.id === normal.id);
    assert.ok(keptNormal, 'the audit entry metadata stays');
    assert.equal(keptNormal.hasScreenshot, false);
    assert.equal(keptNormal.screenshotId, null);
    assert.equal(keptNormal.summary, 'Moved old.txt to Trash');
    const keptRecent = after.find((one) => one.id === recent.id);
    assert.equal(keptRecent.hasScreenshot, true);
    assert.equal(keptRecent.screenshotId, 'shot-recent');

    const filtered = service.listAudit({ app: 'Files' });
    assert.equal(filtered.length, 2);
    assert.equal(filtered.every((one) => one.app === 'Files'), true);
    assert.equal(service.pruneExpiredScreenshots(now), 0);
  } finally {
    db.close();
  }
});

test('L5: recordAudit ignores caller-supplied future and past at, ordering and pruning use server time', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const service = createComputerAuditService(db);
    const fixedNow = Date.parse('2027-01-01T00:00:00.000Z');
    const first = service.recordAudit({
      app: 'Files',
      action: 'open',
      hasScreenshot: true,
      screenshotId: 'shot-a',
      at: new Date(fixedNow + 30 * DAY_MS).toISOString(),
    }, fixedNow);
    assert.equal(first.at, new Date(fixedNow).toISOString());
    const second = service.recordAudit({
      app: 'Files',
      action: 'close',
      hasScreenshot: true,
      screenshotId: 'shot-b',
      at: new Date(fixedNow - 30 * DAY_MS).toISOString(),
    }, fixedNow + 1000);
    assert.equal(second.at, new Date(fixedNow + 1000).toISOString());

    const listed = service.listAudit({ limit: 10 });
    assert.equal(listed[0].id, second.id, 'newest server timestamp comes first');
    assert.equal(service.pruneExpiredScreenshots(fixedNow), 0, 'a past caller at cannot prune early');
    assert.equal(
      service.pruneExpiredScreenshots(fixedNow + 8 * DAY_MS),
      2,
      'both screenshots prune 7 days after their server timestamps'
    );
    assert.equal(service.listAudit({ limit: 10 }).every((entry) => entry.hasScreenshot === false), true);
    assert.throws(() => service.recordAudit({ app: 'Files', action: 'open' }, Number.NaN), /nowMs/);
  } finally {
    db.close();
  }
});

async function boot(dir) {
  const srv = await startServer({ dir });
  async function request(urlPath, options) {
    return srv.request(urlPath, options);
  }
  async function tool(name, args) {
    return srv.tool(name, args);
  }
  return { srv, request, tool };
}

test('HTTP /api/computer/* and MCP tools work end to end and survive a restart', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'my-apps-task29-'));
  let first = await boot(dir);
  let second = null;
  try {
    // Wrong key is refused, owner phone key works.
    const denied = await first.request('/api/computer/audit', { key: MCP_KEY });
    assert.equal(denied.status, 403);

    const oldAt = new Date(Date.now() - 9 * DAY_MS).toISOString();
    const oldEntry = await first.request('/api/computer/audit', {
      method: 'POST',
      body: {
        app: 'Files',
        action: 'delete',
        summary: 'Deleted a draft',
        approvedBy: 'owner',
        hasScreenshot: true,
        screenshotId: 'old-shot',
        at: oldAt,
      },
    });
    assert.equal(oldEntry.status, 201, oldEntry.text);
    assert.equal(oldEntry.body.entry.at === oldAt, false, 'caller-supplied at is ignored over HTTP');
    assert.ok(
      Math.abs(Date.now() - Date.parse(oldEntry.body.entry.at)) < 60_000,
      'stored at uses the server clock'
    );
    assert.equal(oldEntry.body.entry.hasScreenshot, true);
    assert.equal(oldEntry.body.entry.screenshotId, 'old-shot');

    const passwordEntry = await first.request('/api/computer/audit', {
      method: 'POST',
      body: {
        app: 'Browser',
        action: 'type',
        summary: 'Password field',
        hasScreenshot: true,
        screenshotId: 'secret-shot',
        isPasswordField: true,
      },
    });
    assert.equal(passwordEntry.status, 201, passwordEntry.text);
    assert.equal(passwordEntry.body.entry.hasScreenshot, false);
    assert.equal(passwordEntry.body.entry.screenshotId, null);
    assert.equal(passwordEntry.body.entry.isPasswordField, true);

    const badEntry = await first.request('/api/computer/audit', {
      method: 'POST',
      body: { app: 'Browser', action: 'type', extra: 1 },
    });
    assert.equal(badEntry.status, 400);

    // Age the first row in the database so the 7-day retention prune still clears one screenshot.
    {
      const db = new DatabaseSync(first.srv.dataFile);
      try {
        db.exec('PRAGMA busy_timeout = 5000');
        db.prepare('UPDATE computer_audit_log SET at = ? WHERE id = ?').run(oldAt, oldEntry.body.entry.id);
      } finally {
        db.close();
      }
    }
    const pruned = await first.request('/api/computer/audit/prune', { method: 'POST' });
    assert.equal(pruned.status, 200, pruned.text);
    assert.equal(pruned.body.ok, true);
    assert.equal(pruned.body.cleared, 1);

    const auditList = await first.request('/api/computer/audit');
    assert.equal(auditList.status, 200, auditList.text);
    assert.equal(auditList.body.entries.length, 2);
    const oldAfter = auditList.body.entries.find((one) => one.id === oldEntry.body.entry.id);
    assert.equal(oldAfter.hasScreenshot, false);
    assert.equal(oldAfter.screenshotId, null);
    assert.equal(oldAfter.summary, 'Deleted a draft');

    const filtered = await first.request('/api/computer/audit?app=Browser&limit=5');
    assert.equal(filtered.status, 200, filtered.text);
    assert.equal(filtered.body.entries.length, 1);
    assert.equal(filtered.body.entries[0].app, 'Browser');

    const secretText = 'my-really-secret-pw';
    const compiled = await first.tool('teach_skill_compile', {
      name: 'Pay a bill',
      description: 'How the owner pays a bill',
      durationMs: 20 * 60_000,
      steps: [
        { action: 'open', app: 'Browser', target: 'bank.example', text: 'bank.example', atMs: 0 },
        { action: 'type', app: 'Browser', target: 'Password', text: secretText, fieldType: 'password', isPasswordField: true, screenshot: 'pw-shot', atMs: 60_000 },
        { action: 'click', app: 'Browser', target: 'Pay', atMs: 120_000 },
      ],
    });
    assert.equal(compiled.isError, false, compiled.text);
    assert.equal(compiled.data.skill.name, 'Pay a bill');
    assert.equal(compiled.data.skill.durationMs, MAX_TEACH_DURATION_MS);
    assert.ok(compiled.data.warnings.length > 0);
    assert.ok(compiled.data.skill.markdown.includes(REDACTED_PASSWORD_STEP));
    assert.ok(compiled.data.skill.markdown.includes('Sending, paying, deleting and publishing still ask the owner for approval'));
    assert.ok(compiled.data.skill.markdown.includes('Password steps are always typed by the owner by hand'));
    assert.equal(JSON.stringify(compiled.data).includes(secretText), false);
    assert.equal(JSON.stringify(compiled.data).includes('pw-shot'), false);

    const viaHttpSkill = await first.request('/api/computer/skills', {
      method: 'POST',
      body: {
        name: 'Open the notes app',
        description: 'Simple demo skill',
        steps: [{ action: 'click', app: 'Notes', target: 'New note' }],
      },
    });
    assert.equal(viaHttpSkill.status, 201, viaHttpSkill.text);
    const skillId = viaHttpSkill.body.skill.id;
    assert.ok(viaHttpSkill.body.skill.markdown.includes('## Safety'));

    const skills = await first.request('/api/computer/skills');
    assert.equal(skills.status, 200, skills.text);
    assert.equal(skills.body.skills.length, 2);

    const compiledId = compiled.data.skill.id;
    const patched = await first.request(`/api/computer/skills/${compiledId}`, {
      method: 'PATCH',
      body: { name: 'Pay a bill safely', markdown: '# Pay a bill safely\n\n1. Owner types the password.\n' },
    });
    assert.equal(patched.status, 200, patched.text);
    assert.equal(patched.body.skill.name, 'Pay a bill safely');
    assert.equal(patched.body.skill.markdown, '# Pay a bill safely\n\n1. Owner types the password.\n');

    const mcpList = await first.tool('teach_skill_list', {});
    assert.equal(mcpList.isError, false, mcpList.text);
    assert.equal(mcpList.data.count, 2);

    const mcpAudit = await first.tool('computer_audit_list', { limit: 10, app: 'Files' });
    assert.equal(mcpAudit.isError, false, mcpAudit.text);
    assert.equal(mcpAudit.data.count, 1);
    assert.equal(mcpAudit.data.entries[0].action, 'delete');

    for (const bad of [
      ['computer_audit_list', { limit: 0 }],
      ['computer_audit_list', { limit: '5' }],
      ['computer_audit_list', { extra: 1 }],
      ['teach_skill_compile', { steps: [] }],
      ['teach_skill_compile', { name: 'x', steps: 'nope' }],
      ['teach_skill_compile', { name: 'x', steps: [], extra: 1 }],
      ['teach_skill_list', { extra: 1 }],
    ]) {
      const res = await first.tool(bad[0], bad[1]);
      assert.equal(res.isError, true, `${bad[0]} with ${JSON.stringify(bad[1])} must fail`);
    }

    const badPatch = await first.request(`/api/computer/skills/${skillId}`, {
      method: 'PATCH',
      body: { name: '' },
    });
    assert.equal(badPatch.status, 400);
    const missingPatch = await first.request('/api/computer/skills/00000000-0000-4000-8000-000000000000', {
      method: 'PATCH',
      body: { name: 'Gone' },
    });
    assert.equal(missingPatch.status, 404);

    await first.srv.stop();
    second = await boot(dir);

    const auditAfterRestart = await second.request('/api/computer/audit');
    assert.equal(auditAfterRestart.status, 200, auditAfterRestart.text);
    assert.equal(auditAfterRestart.body.entries.length, 2);
    assert.ok(auditAfterRestart.body.entries.some((one) => one.id === passwordEntry.body.entry.id && one.hasScreenshot === false));

    const skillsAfterRestart = await second.request('/api/computer/skills');
    assert.equal(skillsAfterRestart.status, 200, skillsAfterRestart.text);
    assert.equal(skillsAfterRestart.body.skills.length, 2);
    const keptSkill = skillsAfterRestart.body.skills.find((one) => one.id === compiledId);
    assert.ok(keptSkill);
    assert.equal(keptSkill.name, 'Pay a bill safely');
    assert.equal(JSON.stringify(skillsAfterRestart.body).includes(secretText), false);

    const removed = await second.request(`/api/computer/skills/${compiledId}`, { method: 'DELETE' });
    assert.equal(removed.status, 200, removed.text);
    assert.equal(removed.body.ok, true);
    const afterDelete = await second.request('/api/computer/skills');
    assert.equal(afterDelete.body.skills.length, 1);
    const deleteAgain = await second.request(`/api/computer/skills/${compiledId}`, { method: 'DELETE' });
    assert.equal(deleteAgain.status, 404);
  } finally {
    if (first) await first.srv.cleanup();
    if (second) await second.srv.cleanup();
    rmSync(dir, { recursive: true, force: true });
  }
});
