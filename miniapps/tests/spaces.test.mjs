// TASK-30: per-phone isolated spaces, share grants, sentinel consent gate and peer agent messages.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startServer, MCP_KEY } from './helpers.mjs';
import { createSpacesService, evaluateSentinelCheck } from '../src/spaces.mjs';

async function createProfile(srv, displayName, profileId) {
  const res = await srv.request('/api/spaces/profiles', {
    method: 'POST',
    body: profileId === undefined ? { displayName } : { displayName, profileId },
  });
  assert.equal(res.status, 201, res.text);
  return res.body.profile;
}

async function createItem(srv, profileId, fields = {}) {
  const res = await srv.request('/api/spaces/items', {
    method: 'POST',
    body: {
      profileId,
      kind: 'note',
      title: fields.title ?? 'Private note',
      content: fields.content ?? 'content',
    },
  });
  assert.equal(res.status, 201, res.text);
  return res.body.item;
}

// ---------------------------------------------------------------------------
// Sentinel rule unit tests
// ---------------------------------------------------------------------------

test('evaluateSentinelCheck: neverShare is checked first, case-insensitive and Persian/English safe', () => {
  const defaultRule = evaluateSentinelCheck({ text: 'hello', level: 'nothing', neverShare: [] });
  assert.equal(defaultRule.allowed, false);
  assert.equal(defaultRule.reason, 'sharing_off');

  const noLevel = evaluateSentinelCheck({ text: 'hello', neverShare: [] });
  assert.equal(noLevel.allowed, false);
  assert.equal(noLevel.reason, 'sharing_off');

  const off = evaluateSentinelCheck({ text: 'anything', level: 'nothing', neverShare: ['anything'] });
  assert.equal(off.allowed, false);
  assert.equal(off.reason, 'never_share_match');
  assert.equal(off.matchedTerm, 'anything');

  const english = evaluateSentinelCheck({
    text: 'My PASSword is 1234',
    level: 'everything',
    neverShare: ['password'],
  });
  assert.equal(english.allowed, false);
  assert.equal(english.reason, 'never_share_match');
  assert.equal(english.matchedTerm, 'password');

  const persian = evaluateSentinelCheck({
    text: 'رمز حساب من ۱۲۳۴ است',
    level: 'everything',
    neverShare: ['رمز'],
  });
  assert.equal(persian.allowed, false);
  assert.equal(persian.reason, 'never_share_match');
  assert.equal(persian.matchedTerm, 'رمز');

  // Arabic yeh/kaf letters match the Persian forms too.
  const folded = evaluateSentinelCheck({
    text: 'کد ملی',
    level: 'everything',
    neverShare: ['ملي'],
  });
  assert.equal(folded.allowed, false);
  assert.equal(folded.reason, 'never_share_match');

  const allowed = evaluateSentinelCheck({ text: 'hello', level: 'basics', neverShare: ['secret'] });
  assert.equal(allowed.allowed, true);
});

// ---------------------------------------------------------------------------
// Service unit tests: canAccessResource across grants
// ---------------------------------------------------------------------------

test('canAccessResource: owner always allowed; read and edit grants; revoke blocks at once', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const spaces = createSpacesService(db);
    const member = spaces.createProfile({ displayName: 'B' });
    const item = spaces.createItem({ profileId: 'owner', kind: 'note', title: 'Secret', content: 'x' });

    assert.equal(spaces.canAccessResource('owner', 'owner', 'note', item.id, 'read'), true);
    assert.equal(spaces.canAccessResource('owner', 'owner', 'note', item.id, 'write'), true);
    assert.equal(spaces.canAccessResource(member.profileId, 'owner', 'note', item.id, 'read'), false);
    assert.equal(spaces.canAccessResource(member.profileId, 'owner', 'note', item.id, 'write'), false);

    const read = spaces.shareGrant({
      ownerProfileId: 'owner',
      targetProfileId: member.profileId,
      resourceKind: 'note',
      resourceId: item.id,
      permission: 'read',
    });
    assert.equal(spaces.canAccessResource(member.profileId, 'owner', 'note', item.id, 'read'), true);
    assert.equal(spaces.canAccessResource(member.profileId, 'owner', 'note', item.id, 'write'), false);

    const edit = spaces.shareGrant({
      ownerProfileId: 'owner',
      targetProfileId: member.profileId,
      resourceKind: 'note',
      resourceId: item.id,
      permission: 'edit',
    });
    assert.equal(edit.id, read.id, 'the active grant for the same resource is updated in place');
    assert.equal(spaces.canAccessResource(member.profileId, 'owner', 'note', item.id, 'read'), true);
    assert.equal(spaces.canAccessResource(member.profileId, 'owner', 'note', item.id, 'write'), true);

    spaces.revokeGrant(edit.id, 'owner');
    assert.equal(spaces.canAccessResource(member.profileId, 'owner', 'note', item.id, 'read'), false);
    assert.equal(spaces.canAccessResource(member.profileId, 'owner', 'note', item.id, 'write'), false);
    assert.throws(() => spaces.canAccessResource('owner', 'owner', 'note', item.id, 'delete'), /mode must be/);
  } finally {
    db.close();
  }
});

// ---------------------------------------------------------------------------
// HTTP: isolation, grants, sentinel, peer messages
// ---------------------------------------------------------------------------

test('HTTP /api/spaces: profile isolation, explicit read/edit grants and instant revoke', async () => {
  const srv = await startServer();
  try {
    // Owner-authenticated: no key and the assistant key are refused.
    const noKey = await srv.request('/api/spaces/profiles', { key: null });
    assert.equal(noKey.status, 401);
    const mcpKey = await srv.request('/api/spaces/profiles', { key: MCP_KEY });
    assert.equal(mcpKey.status, 403);

    const profiles = await srv.request('/api/spaces/profiles');
    assert.equal(profiles.status, 200, profiles.text);
    assert.ok(profiles.body.profiles.some((one) => one.profileId === 'owner' && one.role === 'owner'));
    assert.equal(profiles.body.count, profiles.body.profiles.length);

    const member = await createProfile(srv, 'Bahar');
    assert.match(member.profileId, /^member-/);
    assert.equal(member.role, 'member');
    assert.deepEqual(member.neverShare, []);

    const duplicate = await srv.request('/api/spaces/profiles', {
      method: 'POST',
      body: { displayName: 'Again', profileId: member.profileId },
    });
    assert.equal(duplicate.status, 409);

    const item = await createItem(srv, 'owner', { title: 'Owner diary', content: 'private text' });
    assert.equal(item.ownerProfileId, 'owner');
    assert.equal(item.kind, 'note');

    const ownerItems = await srv.request('/api/spaces/items?profileId=owner');
    assert.equal(ownerItems.status, 200, ownerItems.text);
    assert.ok(ownerItems.body.items.some((one) => one.id === item.id));
    assert.equal(ownerItems.body.count, 1);

    // Profile B sees only its own items, never A's private items.
    const bList = await srv.request(`/api/spaces/items?profileId=${encodeURIComponent(member.profileId)}`);
    assert.equal(bList.status, 200, bList.text);
    assert.equal(bList.body.items.length, 0);

    const readDenied = await srv.request(
      `/api/spaces/items?profileId=${encodeURIComponent(member.profileId)}&itemId=${item.id}`
    );
    assert.equal(readDenied.status, 403, readDenied.text);

    const listOther = await srv.request(
      `/api/spaces/items?profileId=${encodeURIComponent(member.profileId)}&ownerProfileId=owner`
    );
    assert.equal(listOther.status, 403, listOther.text);

    const writeDenied = await srv.request('/api/spaces/items', {
      method: 'POST',
      body: { profileId: member.profileId, itemId: item.id, title: 'Hacked' },
    });
    assert.equal(writeDenied.status, 403, writeDenied.text);

    const writeOtherSpace = await srv.request('/api/spaces/items', {
      method: 'POST',
      body: { profileId: member.profileId, ownerProfileId: 'owner', kind: 'note', title: 'Injected' },
    });
    assert.equal(writeOtherSpace.status, 403, writeOtherSpace.text);

    // A profile cannot share an item it does not own.
    const stealShare = await srv.request('/api/spaces/grants', {
      method: 'POST',
      body: {
        profileId: member.profileId,
        targetProfileId: 'owner',
        resourceKind: 'note',
        resourceId: item.id,
        permission: 'read',
      },
    });
    assert.equal(stealShare.status, 404, stealShare.text);

    const selfShare = await srv.request('/api/spaces/grants', {
      method: 'POST',
      body: {
        profileId: 'owner',
        targetProfileId: 'owner',
        resourceKind: 'note',
        resourceId: item.id,
        permission: 'read',
      },
    });
    assert.equal(selfShare.status, 400, selfShare.text);

    // Explicit read grant: B reads, but cannot write.
    const readGrantRes = await srv.request('/api/spaces/grants', {
      method: 'POST',
      body: {
        profileId: 'owner',
        targetProfileId: member.profileId,
        resourceKind: 'note',
        resourceId: item.id,
        permission: 'read',
      },
    });
    assert.equal(readGrantRes.status, 201, readGrantRes.text);
    const readGrant = readGrantRes.body.grant;
    assert.equal(readGrant.permission, 'read');
    assert.equal(readGrant.active, true);

    const readAllowed = await srv.request(
      `/api/spaces/items?profileId=${encodeURIComponent(member.profileId)}&itemId=${item.id}`
    );
    assert.equal(readAllowed.status, 200, readAllowed.text);
    assert.equal(readAllowed.body.item.content, 'private text');

    const sharedList = await srv.request(
      `/api/spaces/items?profileId=${encodeURIComponent(member.profileId)}&scope=shared`
    );
    assert.equal(sharedList.status, 200, sharedList.text);
    assert.deepEqual(sharedList.body.items.map((one) => one.id), [item.id]);

    const writeReadOnly = await srv.request('/api/spaces/items', {
      method: 'POST',
      body: { profileId: member.profileId, itemId: item.id, title: 'Changed by B' },
    });
    assert.equal(writeReadOnly.status, 403, writeReadOnly.text);

    const grantsList = await srv.request('/api/spaces/grants?profileId=owner');
    assert.equal(grantsList.status, 200, grantsList.text);
    assert.ok(grantsList.body.grants.some((one) => one.id === readGrant.id));

    // Edit grant: B reads and writes.
    const editGrantRes = await srv.request('/api/spaces/grants', {
      method: 'POST',
      body: {
        profileId: 'owner',
        targetProfileId: member.profileId,
        resourceKind: 'note',
        resourceId: item.id,
        permission: 'edit',
      },
    });
    assert.equal(editGrantRes.status, 201, editGrantRes.text);
    assert.equal(editGrantRes.body.grant.id, readGrant.id);
    assert.equal(editGrantRes.body.grant.permission, 'edit');

    const writeAllowed = await srv.request('/api/spaces/items', {
      method: 'POST',
      body: { profileId: member.profileId, itemId: item.id, title: 'Changed by B', content: 'shared edit' },
    });
    assert.equal(writeAllowed.status, 200, writeAllowed.text);
    assert.equal(writeAllowed.body.item.title, 'Changed by B');
    assert.equal(writeAllowed.body.item.content, 'shared edit');
    assert.equal(writeAllowed.body.item.ownerProfileId, 'owner');

    // Only the grantor or the owner can revoke.
    const revokeByTarget = await srv.request(`/api/spaces/grants/${readGrant.id}`, {
      method: 'DELETE',
      body: { profileId: member.profileId },
    });
    assert.equal(revokeByTarget.status, 403, revokeByTarget.text);

    const revoked = await srv.request(`/api/spaces/grants/${readGrant.id}`, {
      method: 'DELETE',
      body: { profileId: 'owner' },
    });
    assert.equal(revoked.status, 200, revoked.text);
    assert.equal(revoked.body.grant.active, false);
    assert.equal(revoked.body.grant.revokedBy, 'owner');

    const readAfterRevoke = await srv.request(
      `/api/spaces/items?profileId=${encodeURIComponent(member.profileId)}&itemId=${item.id}`
    );
    assert.equal(readAfterRevoke.status, 403, readAfterRevoke.text);
    const writeAfterRevoke = await srv.request('/api/spaces/items', {
      method: 'POST',
      body: { profileId: member.profileId, itemId: item.id, title: 'Again' },
    });
    assert.equal(writeAfterRevoke.status, 403, writeAfterRevoke.text);
    const sharedAfterRevoke = await srv.request(
      `/api/spaces/items?profileId=${encodeURIComponent(member.profileId)}&scope=shared`
    );
    assert.equal(sharedAfterRevoke.body.items.length, 0);

    // The owner profile can revoke a grant made by a member too.
    const memberItem = await createItem(srv, member.profileId, { title: 'Member note' });
    const memberGrantRes = await srv.request('/api/spaces/grants', {
      method: 'POST',
      body: {
        profileId: member.profileId,
        targetProfileId: 'owner',
        resourceKind: 'note',
        resourceId: memberItem.id,
        permission: 'read',
      },
    });
    assert.equal(memberGrantRes.status, 201, memberGrantRes.text);
    const ownerRevoke = await srv.request(`/api/spaces/grants/${memberGrantRes.body.grant.id}`, {
      method: 'DELETE',
    });
    assert.equal(ownerRevoke.status, 200, ownerRevoke.text);
    assert.equal(ownerRevoke.body.grant.active, false);
  } finally {
    await srv.cleanup();
  }
});

test('HTTP /api/spaces/sentinel and peer messages: default nothing, neverShare first, explicit approval', async () => {
  const srv = await startServer();
  try {
    const receiver = await createProfile(srv, 'Receiver');
    const fresh = await createProfile(srv, 'Fresh');

    // Default level is nothing: sharing is off until the receiver enables it.
    const blockedDefault = await srv.request('/api/spaces/peer-messages', {
      method: 'POST',
      body: { fromProfileId: 'owner', toProfileId: receiver.profileId, text: 'hello' },
    });
    assert.equal(blockedDefault.status, 403, blockedDefault.text);
    assert.equal(blockedDefault.body.code, 'sharing_off');

    // neverShare is checked BEFORE the level: a match beats the default nothing.
    const neverSet = await srv.request('/api/spaces/sentinel', {
      method: 'PUT',
      body: { profileId: fresh.profileId, neverShare: ['secret', 'رمز'] },
    });
    assert.equal(neverSet.status, 200, neverSet.text);
    assert.deepEqual(neverSet.body.profile.neverShare, ['secret', 'رمز']);

    const firstCheck = await srv.request('/api/spaces/peer-messages', {
      method: 'POST',
      body: { fromProfileId: 'owner', toProfileId: fresh.profileId, text: 'here is a SECRET' },
    });
    assert.equal(firstCheck.status, 403, firstCheck.text);
    assert.equal(firstCheck.body.code, 'never_share_match');

    const persianCheck = await srv.request('/api/spaces/peer-messages', {
      method: 'POST',
      body: { fromProfileId: 'owner', toProfileId: fresh.profileId, text: 'این رمز است' },
    });
    assert.equal(persianCheck.status, 403, persianCheck.text);
    assert.equal(persianCheck.body.code, 'never_share_match');

    // Explicit nothing keeps sharing off.
    const setNothing = await srv.request('/api/spaces/sentinel', {
      method: 'PUT',
      body: { profileId: fresh.profileId, peerProfileId: 'owner', level: 'nothing' },
    });
    assert.equal(setNothing.status, 200, setNothing.text);
    assert.equal(setNothing.body.rule.level, 'nothing');
    const stillOff = await srv.request('/api/spaces/peer-messages', {
      method: 'POST',
      body: { fromProfileId: 'owner', toProfileId: fresh.profileId, text: 'clean text' },
    });
    assert.equal(stillOff.status, 403, stillOff.text);
    assert.equal(stillOff.body.code, 'sharing_off');

    // Receiver enables the pair and sets neverShare terms.
    const enabled = await srv.request('/api/spaces/sentinel', {
      method: 'PUT',
      body: {
        profileId: receiver.profileId,
        neverShare: ['password', 'رمز'],
        peerProfileId: 'owner',
        level: 'everything',
      },
    });
    assert.equal(enabled.status, 200, enabled.text);
    assert.equal(enabled.body.rule.level, 'everything');
    assert.deepEqual(enabled.body.profile.neverShare, ['password', 'رمز']);
    assert.equal(enabled.body.rules.length, 1);

    // Sender neverShare blocks outgoing messages too.
    const ownerNever = await srv.request('/api/spaces/sentinel', {
      method: 'PUT',
      body: { profileId: 'owner', neverShare: ['do not share'] },
    });
    assert.equal(ownerNever.status, 200, ownerNever.text);
    const outgoingBlocked = await srv.request('/api/spaces/peer-messages', {
      method: 'POST',
      body: { fromProfileId: 'owner', toProfileId: receiver.profileId, text: 'Please DO NOT SHARE this' },
    });
    assert.equal(outgoingBlocked.status, 403, outgoingBlocked.text);
    assert.equal(outgoingBlocked.body.code, 'never_share_match');

    // Incoming neverShare blocks text that meets the receiver list.
    const incomingBlocked = await srv.request('/api/spaces/peer-messages', {
      method: 'POST',
      body: { fromProfileId: 'owner', toProfileId: receiver.profileId, text: 'my password is 1' },
    });
    assert.equal(incomingBlocked.status, 403, incomingBlocked.text);
    assert.equal(incomingBlocked.body.code, 'never_share_match');

    // A clean peer message is stored as pending_review and never auto-replies.
    const sent = await srv.request('/api/spaces/peer-messages', {
      method: 'POST',
      body: {
        fromProfileId: 'owner',
        toProfileId: receiver.profileId,
        text: 'Can we meet at 5?',
        kind: 'question',
      },
    });
    assert.equal(sent.status, 201, sent.text);
    const message = sent.body.message;
    assert.equal(message.origin, 'peer_agent');
    assert.equal(message.countsAsOwnerWord, false);
    assert.equal(message.autoReplied, false);
    assert.equal(message.status, 'pending_review');
    assert.equal(message.kind, 'question');
    assert.equal(message.replyText, null);

    const inbox = await srv.request(
      `/api/spaces/peer-messages?profileId=${encodeURIComponent(receiver.profileId)}&status=pending_review`
    );
    assert.equal(inbox.status, 200, inbox.text);
    assert.equal(inbox.body.count, 1);
    assert.equal(inbox.body.messages[0].id, message.id);

    // Only the receiver can approve, and the message stays pending.
    const wrongApprover = await srv.request(`/api/spaces/peer-messages/${message.id}/approve`, {
      method: 'POST',
      body: { profileId: 'owner', replyText: 'yes' },
    });
    assert.equal(wrongApprover.status, 403, wrongApprover.text);

    // Reply text is checked against receiver neverShare even at level everything.
    const blockedReply = await srv.request(`/api/spaces/peer-messages/${message.id}/approve`, {
      method: 'POST',
      body: { profileId: receiver.profileId, replyText: 'my PASSWORD is 1234' },
    });
    assert.equal(blockedReply.status, 403, blockedReply.text);
    assert.equal(blockedReply.body.code, 'never_share_match');
    const stillPending = await srv.request(
      `/api/spaces/peer-messages?profileId=${encodeURIComponent(receiver.profileId)}&status=pending_review`
    );
    assert.equal(stillPending.body.count, 1);

    const blockedPersianReply = await srv.request(`/api/spaces/peer-messages/${message.id}/approve`, {
      method: 'POST',
      body: { profileId: receiver.profileId, replyText: 'رمز من را نمی‌گویم' },
    });
    assert.equal(blockedPersianReply.status, 403, blockedPersianReply.text);
    assert.equal(blockedPersianReply.body.code, 'never_share_match');

    const approved = await srv.request(`/api/spaces/peer-messages/${message.id}/approve`, {
      method: 'POST',
      body: { profileId: receiver.profileId, replyText: 'Yes, 5 is good.' },
    });
    assert.equal(approved.status, 200, approved.text);
    assert.equal(approved.body.message.status, 'approved');
    assert.equal(approved.body.message.replyText, 'Yes, 5 is good.');
    assert.equal(approved.body.message.autoReplied, false);
    assert.equal(approved.body.message.countsAsOwnerWord, false);
    assert.equal(approved.body.message.decidedBy, receiver.profileId);

    const approveAgain = await srv.request(`/api/spaces/peer-messages/${message.id}/approve`, {
      method: 'POST',
      body: { profileId: receiver.profileId },
    });
    assert.equal(approveAgain.status, 409);

    // A second message is denied by the receiver.
    const second = await srv.request('/api/spaces/peer-messages', {
      method: 'POST',
      body: { fromProfileId: 'owner', toProfileId: receiver.profileId, text: 'Sell me a car?' },
    });
    assert.equal(second.status, 201, second.text);
    const denyByWrong = await srv.request(`/api/spaces/peer-messages/${second.body.message.id}/deny`, {
      method: 'POST',
      body: { profileId: 'owner' },
    });
    assert.equal(denyByWrong.status, 403);
    const denied = await srv.request(`/api/spaces/peer-messages/${second.body.message.id}/deny`, {
      method: 'POST',
      body: { profileId: receiver.profileId },
    });
    assert.equal(denied.status, 200, denied.text);
    assert.equal(denied.body.message.status, 'denied');
    assert.equal(denied.body.message.autoReplied, false);

    const allMessages = await srv.request('/api/spaces/peer-messages');
    assert.equal(allMessages.status, 200, allMessages.text);
    assert.equal(allMessages.body.count, 2);
    assert.ok(allMessages.body.messages.every((one) => one.origin === 'peer_agent' && one.autoReplied === false));

    const badStatus = await srv.request('/api/spaces/peer-messages?status=pending');
    assert.equal(badStatus.status, 400);
  } finally {
    await srv.cleanup();
  }
});

// ---------------------------------------------------------------------------
// MCP tools end to end
// ---------------------------------------------------------------------------

test('MCP space_* and peer_agent_* tools: profiles, grants, shared_with_me, revoke, send, inbox', async () => {
  const srv = await startServer();
  try {
    const app = await srv.tool('app_create', {
      name: 'Shared tracker',
      icon: '📦',
      description: 'tracker',
      html: '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><p>ok</p></body></html>',
    });
    assert.equal(app.isError, false, app.text);
    const appId = app.data.app.id;

    const profileRes = await createProfile(srv, 'MCP Member', 'member-mcp-test');
    assert.equal(profileRes.profileId, 'member-mcp-test');
    const memberId = profileRes.profileId;

    const listed = await srv.tool('space_profile_list', {});
    assert.equal(listed.isError, false, listed.text);
    assert.equal(listed.data.count, 2);
    assert.ok(listed.data.profiles.some((one) => one.profileId === memberId));

    const item = await createItem(srv, 'owner', { title: 'MCP note', content: 'from owner' });

    const grantRes = await srv.tool('space_share_grant', {
      profileId: 'owner',
      targetProfileId: memberId,
      resourceKind: 'note',
      resourceId: item.id,
      permission: 'read',
    });
    assert.equal(grantRes.isError, false, grantRes.text);
    const grantId = grantRes.data.grant.id;
    assert.equal(grantRes.data.grant.active, true);

    const appGrant = await srv.tool('space_share_grant', {
      profileId: 'owner',
      targetProfileId: memberId,
      resourceKind: 'my_app',
      resourceId: appId,
      permission: 'edit',
    });
    assert.equal(appGrant.isError, false, appGrant.text);
    assert.equal(appGrant.data.grant.resourceKind, 'my_app');

    const shared = await srv.tool('space_shared_with_me', { profileId: memberId });
    assert.equal(shared.isError, false, shared.text);
    assert.equal(shared.data.count, 2);
    assert.ok(shared.data.grants.some((one) => one.id === grantId && one.canRead === true && one.canWrite === false));
    const appEntry = shared.data.grants.find((one) => one.resourceId === appId);
    assert.equal(appEntry.canWrite, true);
    assert.equal(appEntry.resource.title, 'Shared tracker');

    // Bad inputs are refused.
    assert.equal((await srv.tool('space_share_grant', { __unknown: 1 })).isError, true);
    assert.equal((await srv.tool('space_profile_list', { extra: true })).isError, true);
    assert.equal((await srv.tool('space_share_revoke', { grantId, actorProfileId: memberId })).isError, true);
    assert.equal((await srv.tool('space_share_revoke', {})).isError, true);
    assert.equal((await srv.tool('peer_agent_send', {})).isError, true);

    const revoked = await srv.tool('space_share_revoke', { grantId, actorProfileId: 'owner' });
    assert.equal(revoked.isError, false, revoked.text);
    assert.equal(revoked.data.grant.active, false);
    const sharedAfter = await srv.tool('space_shared_with_me', { profileId: memberId });
    assert.equal(sharedAfter.data.count, 1);
    assert.equal(sharedAfter.data.grants.some((one) => one.id === grantId), false);

    // Peer send is blocked until the receiver enables the pair.
    const blocked = await srv.tool('peer_agent_send', {
      fromProfileId: 'owner',
      toProfileId: memberId,
      text: 'Are you there?',
    });
    assert.equal(blocked.isError, true);
    assert.match(blocked.text, /Sharing is off/);

    const sentinel = await srv.request('/api/spaces/sentinel', {
      method: 'PUT',
      body: { profileId: memberId, peerProfileId: 'owner', level: 'basics' },
    });
    assert.equal(sentinel.status, 200, sentinel.text);

    const sent = await srv.tool('peer_agent_send', {
      fromProfileId: 'owner',
      toProfileId: memberId,
      text: 'Are you there?',
      kind: 'question',
    });
    assert.equal(sent.isError, false, sent.text);
    assert.equal(sent.data.message.origin, 'peer_agent');
    assert.equal(sent.data.message.countsAsOwnerWord, false);
    assert.equal(sent.data.message.autoReplied, false);
    assert.equal(sent.data.message.status, 'pending_review');

    const inbox = await srv.tool('peer_agent_inbox', { profileId: memberId });
    assert.equal(inbox.isError, false, inbox.text);
    assert.equal(inbox.data.count, 1);
    assert.equal(inbox.data.messages[0].id, sent.data.message.id);
    assert.equal(inbox.data.messages[0].origin, 'peer_agent');
    assert.equal(inbox.data.messages[0].autoReplied, false);
    assert.equal(inbox.data.messages[0].countsAsOwnerWord, false);

    const sentBox = await srv.tool('peer_agent_inbox', { profileId: 'owner', box: 'sent' });
    assert.equal(sentBox.isError, false, sentBox.text);
    assert.equal(sentBox.data.count, 1);
  } finally {
    await srv.cleanup();
  }
});

// ---------------------------------------------------------------------------
// SQLite persistence across restart
// ---------------------------------------------------------------------------

test('spaces persist in SQLite across a server restart: profiles, items, grants, sentinel and inbox', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'my-apps-spaces-'));
  let srv = await startServer({ dir });
  try {
    const member = await createProfile(srv, 'Persisted Member', 'member-persist');
    const item = await createItem(srv, 'owner', { title: 'Persisted note', content: 'saved' });
    const grantRes = await srv.request('/api/spaces/grants', {
      method: 'POST',
      body: {
        profileId: 'owner',
        targetProfileId: member.profileId,
        resourceKind: 'note',
        resourceId: item.id,
        permission: 'read',
      },
    });
    assert.equal(grantRes.status, 201, grantRes.text);
    const grantId = grantRes.body.grant.id;

    const sentinel = await srv.request('/api/spaces/sentinel', {
      method: 'PUT',
      body: {
        profileId: member.profileId,
        neverShare: ['password'],
        peerProfileId: 'owner',
        level: 'everything',
      },
    });
    assert.equal(sentinel.status, 200, sentinel.text);

    const sent = await srv.request('/api/spaces/peer-messages', {
      method: 'POST',
      body: { fromProfileId: 'owner', toProfileId: member.profileId, text: 'Remember this' },
    });
    assert.equal(sent.status, 201, sent.text);
    const messageId = sent.body.message.id;

    await srv.cleanup();
    srv = await startServer({ dir });

    const profiles = await srv.request('/api/spaces/profiles');
    assert.equal(profiles.status, 200, profiles.text);
    const persisted = profiles.body.profiles.find((one) => one.profileId === member.profileId);
    assert.ok(persisted, 'member profile persists');
    assert.equal(persisted.displayName, 'Persisted Member');
    assert.deepEqual(persisted.neverShare, ['password']);

    // The read grant still works after restart.
    const read = await srv.request(
      `/api/spaces/items?profileId=${encodeURIComponent(member.profileId)}&itemId=${item.id}`
    );
    assert.equal(read.status, 200, read.text);
    assert.equal(read.body.item.content, 'saved');

    const grants = await srv.request('/api/spaces/grants?profileId=owner');
    assert.equal(grants.status, 200, grants.text);
    assert.ok(grants.body.grants.some((one) => one.id === grantId && one.active === true));

    // Sentinel still blocks the neverShare term.
    const blocked = await srv.request('/api/spaces/peer-messages', {
      method: 'POST',
      body: { fromProfileId: 'owner', toProfileId: member.profileId, text: 'my password' },
    });
    assert.equal(blocked.status, 403, blocked.text);
    assert.equal(blocked.body.code, 'never_share_match');

    const inbox = await srv.request(
      `/api/spaces/peer-messages?profileId=${encodeURIComponent(member.profileId)}`
    );
    assert.equal(inbox.status, 200, inbox.text);
    assert.equal(inbox.body.count, 1);
    assert.equal(inbox.body.messages[0].id, messageId);
    assert.equal(inbox.body.messages[0].status, 'pending_review');
    assert.equal(inbox.body.messages[0].origin, 'peer_agent');

    // Revocation persists too.
    const revoked = await srv.request(`/api/spaces/grants/${grantId}`, {
      method: 'DELETE',
      body: { profileId: 'owner' },
    });
    assert.equal(revoked.status, 200, revoked.text);
    await srv.cleanup();
    srv = await startServer({ dir });
    const afterRevoke = await srv.request(
      `/api/spaces/items?profileId=${encodeURIComponent(member.profileId)}&itemId=${item.id}`
    );
    assert.equal(afterRevoke.status, 403, afterRevoke.text);
  } finally {
    await srv.cleanup();
    rmSync(dir, { recursive: true, force: true });
  }
});
