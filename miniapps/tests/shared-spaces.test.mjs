// TASK-31: Meta Muse-style Multiplayer Shared Spaces (can_view / can_use / can_edit_code).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer, MCP_KEY } from './helpers.mjs';
import { canActInSharedSpace, SHARED_SPACE_ROLES } from '../src/spaces.mjs';

async function createProfile(srv, displayName) {
  const res = await srv.request('/api/spaces/profiles', {
    method: 'POST',
    body: { displayName },
  });
  assert.equal(res.status, 201, res.text);
  return res.body.profile;
}

async function createSpace(srv, name, ownerProfileId) {
  const body = ownerProfileId === undefined ? { name } : { name, ownerProfileId };
  const res = await srv.request('/api/spaces/shared', { method: 'POST', body });
  assert.equal(res.status, 201, res.text);
  return res.body.space;
}

async function invite(srv, spaceId, targetProfileId, role, actorProfileId = 'owner') {
  const body = { targetProfileId, actorProfileId };
  if (role !== undefined) body.role = role;
  const res = await srv.request(`/api/spaces/shared/${spaceId}/members`, { method: 'POST', body });
  assert.equal(res.status, 201, res.text);
  return res.body.member;
}

async function postItem(srv, spaceId, profileId, fields) {
  return srv.request(`/api/spaces/shared/${spaceId}/items`, {
    method: 'POST',
    body: { profileId, kind: 'note', ...fields },
  });
}

// ---------------------------------------------------------------------------
// Pure permission helper
// ---------------------------------------------------------------------------

test('canActInSharedSpace: three roles plus owner manage', () => {
  assert.deepEqual([...SHARED_SPACE_ROLES], ['can_view', 'can_use', 'can_edit_code']);

  for (const action of ['view', 'use', 'edit_code', 'manage']) {
    assert.equal(canActInSharedSpace('owner', 'owner', null, action), true, `owner can ${action}`);
  }

  // can_view: view only.
  assert.equal(canActInSharedSpace('m', 'owner', 'can_view', 'view'), true);
  assert.equal(canActInSharedSpace('m', 'owner', 'can_view', 'use'), false);
  assert.equal(canActInSharedSpace('m', 'owner', 'can_view', 'edit_code'), false);
  assert.equal(canActInSharedSpace('m', 'owner', 'can_view', 'manage'), false);

  // can_use: view and use, no code edits, no manage.
  assert.equal(canActInSharedSpace('m', 'owner', 'can_use', 'view'), true);
  assert.equal(canActInSharedSpace('m', 'owner', 'can_use', 'use'), true);
  assert.equal(canActInSharedSpace('m', 'owner', 'can_use', 'edit_code'), false);
  assert.equal(canActInSharedSpace('m', 'owner', 'can_use', 'manage'), false);

  // can_edit_code: view, use and code edits, no manage.
  assert.equal(canActInSharedSpace('m', 'owner', 'can_edit_code', 'view'), true);
  assert.equal(canActInSharedSpace('m', 'owner', 'can_edit_code', 'use'), true);
  assert.equal(canActInSharedSpace('m', 'owner', 'can_edit_code', 'edit_code'), true);
  assert.equal(canActInSharedSpace('m', 'owner', 'can_edit_code', 'manage'), false);

  // Non-member and invalid input never pass.
  assert.equal(canActInSharedSpace('m', 'owner', null, 'view'), false);
  assert.equal(canActInSharedSpace('m', 'owner', undefined, 'use'), false);
  assert.equal(canActInSharedSpace('m', 'owner', 'boss', 'view'), false);
  assert.equal(canActInSharedSpace('', 'owner', 'can_view', 'view'), false);
  assert.equal(canActInSharedSpace('owner', 'owner', null, 'delete'), false);
});

// ---------------------------------------------------------------------------
// HTTP: roles, manage, proposals, revocation, deletion
// ---------------------------------------------------------------------------

test('HTTP /api/spaces/shared: three permission tiers, owner manage, proposals and revocation', async () => {
  const srv = await startServer();
  try {
    // Owner-authenticated only.
    assert.equal((await srv.request('/api/spaces/shared', { key: null })).status, 401);
    assert.equal((await srv.request('/api/spaces/shared', { key: MCP_KEY })).status, 403);

    const viewer = await createProfile(srv, 'Viewer');
    const user = await createProfile(srv, 'User');
    const coder = await createProfile(srv, 'Coder');
    const outsider = await createProfile(srv, 'Outsider');

    const space = await createSpace(srv, 'Muse Team Space');
    assert.equal(space.name, 'Muse Team Space');
    assert.equal(space.ownerProfileId, 'owner');

    const badName = await srv.request('/api/spaces/shared', { method: 'POST', body: {} });
    assert.equal(badName.status, 400);

    const ownerList = await srv.request('/api/spaces/shared');
    assert.equal(ownerList.status, 200, ownerList.text);
    assert.ok(ownerList.body.spaces.some((one) => one.id === space.id && one.role === 'owner'));
    assert.equal(ownerList.body.count, ownerList.body.spaces.length);

    // Outsider cannot see the space before or after invite.
    const outsiderBefore = await srv.request(
      `/api/spaces/shared?profileId=${encodeURIComponent(outsider.profileId)}`
    );
    assert.equal(outsiderBefore.status, 200, outsiderBefore.text);
    assert.equal(outsiderBefore.body.spaces.some((one) => one.id === space.id), false);

    const invitedViewer = await invite(srv, space.id, viewer.profileId, 'can_view');
    assert.equal(invitedViewer.role, 'can_view');
    const invitedUser = await invite(srv, space.id, user.profileId, 'can_use');
    assert.equal(invitedUser.role, 'can_use');
    const invitedCoder = await invite(srv, space.id, coder.profileId, 'can_edit_code');
    assert.equal(invitedCoder.role, 'can_edit_code');

    // Bad invites: duplicate, owner, invalid role.
    const duplicate = await srv.request(`/api/spaces/shared/${space.id}/members`, {
      method: 'POST',
      body: { targetProfileId: viewer.profileId },
    });
    assert.equal(duplicate.status, 409, duplicate.text);
    const ownerInvite = await srv.request(`/api/spaces/shared/${space.id}/members`, {
      method: 'POST',
      body: { targetProfileId: 'owner' },
    });
    assert.equal(ownerInvite.status, 400, ownerInvite.text);
    const badRole = await srv.request(`/api/spaces/shared/${space.id}/members`, {
      method: 'POST',
      body: { targetProfileId: outsider.profileId, role: 'admin' },
    });
    assert.equal(badRole.status, 400, badRole.text);

    // can_view: view items only.
    const viewerItems = await srv.request(
      `/api/spaces/shared/${space.id}/items?profileId=${encodeURIComponent(viewer.profileId)}`
    );
    assert.equal(viewerItems.status, 200, viewerItems.text);
    assert.equal(viewerItems.body.count, 0);
    const viewerPost = await postItem(srv, space.id, viewer.profileId, { title: 'Blocked' });
    assert.equal(viewerPost.status, 403, viewerPost.text);
    const viewerProposal = await srv.request(`/api/spaces/shared/${space.id}/proposals`, {
      method: 'POST',
      body: { profileId: viewer.profileId, targetProfileId: 'owner', summary: 'Do something' },
    });
    assert.equal(viewerProposal.status, 403, viewerProposal.text);
    const viewerManage = await srv.request(`/api/spaces/shared/${space.id}/members`, {
      method: 'POST',
      body: { profileId: viewer.profileId, targetProfileId: outsider.profileId },
    });
    assert.equal(viewerManage.status, 403, viewerManage.text);
    const viewerDelete = await srv.request(`/api/spaces/shared/${space.id}`, {
      method: 'DELETE',
      body: { profileId: viewer.profileId },
    });
    assert.equal(viewerDelete.status, 403, viewerDelete.text);

    // can_use: notes and files, not app code, not manage.
    const userNote = await postItem(srv, space.id, user.profileId, {
      title: 'Team note',
      content: 'first note',
    });
    assert.equal(userNote.status, 201, userNote.text);
    const noteId = userNote.body.item.id;
    assert.equal(userNote.body.item.authorProfileId, user.profileId);
    assert.equal(userNote.body.item.countsAsOwnerWord, false);
    const userFile = await postItem(srv, space.id, user.profileId, {
      kind: 'file',
      title: 'Spec file',
      content: 'file text',
    });
    assert.equal(userFile.status, 201, userFile.text);
    const userPatchNote = await srv.request(`/api/spaces/shared/${space.id}/items/${noteId}`, {
      method: 'PATCH',
      body: { profileId: user.profileId, content: 'checked item' },
    });
    assert.equal(userPatchNote.status, 200, userPatchNote.text);
    assert.equal(userPatchNote.body.item.content, 'checked item');

    const userCodePost = await postItem(srv, space.id, user.profileId, {
      kind: 'my_app',
      title: 'App code',
      content: '<html></html>',
    });
    assert.equal(userCodePost.status, 403, userCodePost.text);
    const userProposal = await srv.request(`/api/spaces/shared/${space.id}/proposals`, {
      method: 'POST',
      body: {
        profileId: user.profileId,
        targetProfileId: 'owner',
        summary: 'Send the weekly report to Gmail',
      },
    });
    assert.equal(userProposal.status, 201, userProposal.text);
    const proposal = userProposal.body.proposal;
    assert.equal(proposal.kind, 'proposal');
    assert.equal(proposal.countsAsOwnerWord, false);
    assert.equal(proposal.autoExecuted, false);
    assert.equal(proposal.requiresTargetApproval, true);
    assert.equal(proposal.targetProfileId, 'owner');
    assert.equal(proposal.authorProfileId, user.profileId);
    assert.equal(proposal.content, 'Send the weekly report to Gmail');

    const userManage = await srv.request(`/api/spaces/shared/${space.id}/members`, {
      method: 'POST',
      body: { profileId: user.profileId, targetProfileId: outsider.profileId, role: 'can_view' },
    });
    assert.equal(userManage.status, 403, userManage.text);
    const userDelete = await srv.request(`/api/spaces/shared/${space.id}`, {
      method: 'DELETE',
      body: { profileId: user.profileId },
    });
    assert.equal(userDelete.status, 403, userDelete.text);

    // can_edit_code: also app code and structure, still no manage.
    const coderCodePost = await postItem(srv, space.id, coder.profileId, {
      kind: 'my_app',
      title: 'Shared app',
      content: '<html><body>v1</body></html>',
    });
    assert.equal(coderCodePost.status, 201, coderCodePost.text);
    const codeId = coderCodePost.body.item.id;
    const userPatchCode = await srv.request(`/api/spaces/shared/${space.id}/items/${codeId}`, {
      method: 'PATCH',
      body: { profileId: user.profileId, content: '<html><body>hack</body></html>' },
    });
    assert.equal(userPatchCode.status, 403, userPatchCode.text);
    const coderPatchCode = await srv.request(`/api/spaces/shared/${space.id}/items/${codeId}`, {
      method: 'PATCH',
      body: { profileId: coder.profileId, content: '<html><body>v2</body></html>' },
    });
    assert.equal(coderPatchCode.status, 200, coderPatchCode.text);
    assert.equal(coderPatchCode.body.item.content, '<html><body>v2</body></html>');
    const coderManage = await srv.request(`/api/spaces/shared/${space.id}/members`, {
      method: 'POST',
      body: { profileId: coder.profileId, targetProfileId: outsider.profileId },
    });
    assert.equal(coderManage.status, 403, coderManage.text);
    const coderDelete = await srv.request(`/api/spaces/shared/${space.id}`, {
      method: 'DELETE',
      body: { profileId: coder.profileId },
    });
    assert.equal(coderDelete.status, 403, coderDelete.text);

    // Outsider is still blocked.
    const outsiderItems = await srv.request(
      `/api/spaces/shared/${space.id}/items?profileId=${encodeURIComponent(outsider.profileId)}`
    );
    assert.equal(outsiderItems.status, 403, outsiderItems.text);
    const outsiderPost = await postItem(srv, space.id, outsider.profileId, { title: 'Nope' });
    assert.equal(outsiderPost.status, 403, outsiderPost.text);

    // Owner sees every item, including the proposal.
    const ownerItems = await srv.request(`/api/spaces/shared/${space.id}/items?profileId=owner`);
    assert.equal(ownerItems.status, 200, ownerItems.text);
    assert.ok(ownerItems.body.items.some((one) => one.id === proposal.id));
    assert.ok(ownerItems.body.items.some((one) => one.id === codeId));

    // Owner changes a role: can_view -> can_use works, can_view again blocks.
    const promoted = await srv.request(
      `/api/spaces/shared/${space.id}/members/${viewer.profileId}`,
      { method: 'PATCH', body: { role: 'can_use' } }
    );
    assert.equal(promoted.status, 200, promoted.text);
    assert.equal(promoted.body.member.role, 'can_use');
    const viewerNowPosts = await postItem(srv, space.id, viewer.profileId, { title: 'Allowed now' });
    assert.equal(viewerNowPosts.status, 201, viewerNowPosts.text);
    const demoted = await srv.request(
      `/api/spaces/shared/${space.id}/members/${viewer.profileId}`,
      { method: 'PATCH', body: { role: 'can_view' } }
    );
    assert.equal(demoted.status, 200, demoted.text);
    assert.equal(demoted.body.member.role, 'can_view');
    const viewerBlockedAgain = await postItem(srv, space.id, viewer.profileId, { title: 'Blocked again' });
    assert.equal(viewerBlockedAgain.status, 403, viewerBlockedAgain.text);
    const missingMemberPatch = await srv.request(
      `/api/spaces/shared/${space.id}/members/${outsider.profileId}`,
      { method: 'PATCH', body: { role: 'can_use' } }
    );
    assert.equal(missingMemberPatch.status, 404, missingMemberPatch.text);

    // Removing a member revokes access at once.
    const removedUser = await srv.request(
      `/api/spaces/shared/${space.id}/members/${user.profileId}`,
      { method: 'DELETE', body: { actorProfileId: 'owner' } }
    );
    assert.equal(removedUser.status, 200, removedUser.text);
    assert.equal(removedUser.body.removed.removed, true);
    const userReadAfterRemove = await srv.request(
      `/api/spaces/shared/${space.id}/items?profileId=${encodeURIComponent(user.profileId)}`
    );
    assert.equal(userReadAfterRemove.status, 403, userReadAfterRemove.text);
    const userPostAfterRemove = await postItem(srv, space.id, user.profileId, { title: 'Gone' });
    assert.equal(userPostAfterRemove.status, 403, userPostAfterRemove.text);
    const userProposalAfterRemove = await srv.request(`/api/spaces/shared/${space.id}/proposals`, {
      method: 'POST',
      body: { profileId: user.profileId, targetProfileId: 'owner', summary: 'Gone proposal' },
    });
    assert.equal(userProposalAfterRemove.status, 403, userProposalAfterRemove.text);
    const removedViewer = await srv.request(
      `/api/spaces/shared/${space.id}/members/${viewer.profileId}`,
      { method: 'DELETE' }
    );
    assert.equal(removedViewer.status, 200, removedViewer.text);

    // Reader list shape for a remaining member.
    const coderList = await srv.request(
      `/api/spaces/shared?profileId=${encodeURIComponent(coder.profileId)}`
    );
    assert.equal(coderList.status, 200, coderList.text);
    const coderSpace = coderList.body.spaces.find((one) => one.id === space.id);
    assert.ok(coderSpace);
    assert.equal(coderSpace.role, 'can_edit_code');

    // Deleting the space revokes access for everyone at once.
    const deleted = await srv.request(`/api/spaces/shared/${space.id}`, {
      method: 'DELETE',
      body: { actorProfileId: 'owner' },
    });
    assert.equal(deleted.status, 200, deleted.text);
    assert.equal(deleted.body.ok, true);
    assert.equal(deleted.body.space.deleted, true);

    const coderAfterDelete = await srv.request(
      `/api/spaces/shared/${space.id}/items?profileId=${encodeURIComponent(coder.profileId)}`
    );
    assert.equal(coderAfterDelete.status, 404, coderAfterDelete.text);
    const ownerAfterDelete = await srv.request(
      `/api/spaces/shared/${space.id}/items?profileId=owner`
    );
    assert.equal(ownerAfterDelete.status, 404, ownerAfterDelete.text);
    const inviteAfterDelete = await srv.request(`/api/spaces/shared/${space.id}/members`, {
      method: 'POST',
      body: { targetProfileId: outsider.profileId },
    });
    assert.equal(inviteAfterDelete.status, 404, inviteAfterDelete.text);
    const postAfterDelete = await postItem(srv, space.id, 'owner', { title: 'Gone' });
    assert.equal(postAfterDelete.status, 404, postAfterDelete.text);

    const ownerListAfter = await srv.request('/api/spaces/shared');
    assert.equal(ownerListAfter.body.spaces.some((one) => one.id === space.id), false);
    const coderListAfter = await srv.request(
      `/api/spaces/shared?profileId=${encodeURIComponent(coder.profileId)}`
    );
    assert.equal(coderListAfter.body.spaces.some((one) => one.id === space.id), false);

    // Bad inputs on items and proposals.
    const badSpaces = await createSpace(srv, 'Validation Space');
    const badItemKind = await postItem(srv, badSpaces.id, 'owner', { kind: 'proposal', title: 'x' });
    assert.equal(badItemKind.status, 400, badItemKind.text);
    const missingItem = await srv.request(`/api/spaces/shared/${badSpaces.id}/items/missing-item`, {
      method: 'PATCH',
      body: { profileId: 'owner', title: 'x' },
    });
    assert.equal(missingItem.status, 404, missingItem.text);
    const unknownPatch = await srv.request(`/api/spaces/shared/${badSpaces.id}/items/unknown-id`, {
      method: 'PATCH',
      body: { title: 'x' },
    });
    assert.equal(unknownPatch.status, 404, unknownPatch.text);
    const selfProposal = await srv.request(`/api/spaces/shared/${badSpaces.id}/proposals`, {
      method: 'POST',
      body: { profileId: 'owner', targetProfileId: 'owner', summary: 'Self action' },
    });
    assert.equal(selfProposal.status, 400, selfProposal.text);
    const missingSummary = await srv.request(`/api/spaces/shared/${badSpaces.id}/proposals`, {
      method: 'POST',
      body: { profileId: 'owner', targetProfileId: coder.profileId },
    });
    assert.equal(missingSummary.status, 400, missingSummary.text);
    const unknownField = await srv.request('/api/spaces/shared', {
      method: 'POST',
      body: { name: 'Extra', extra: true },
    });
    assert.equal(unknownField.status, 400, unknownField.text);
  } finally {
    await srv.cleanup();
  }
});

// ---------------------------------------------------------------------------
// MCP tools end to end
// ---------------------------------------------------------------------------

test('MCP shared_space_* tools work end to end and enforce roles', async () => {
  const srv = await startServer();
  try {
    const viewerProfile = await createProfile(srv, 'MCP Viewer');
    const created = await srv.tool('shared_space_create', {
      name: 'MCP Shared Space',
      description: 'Team work',
    });
    assert.equal(created.isError, false, created.text);
    const space = created.data.space;
    assert.equal(space.ownerProfileId, 'owner');
    assert.equal(space.name, 'MCP Shared Space');

    const hiredViewer = await srv.tool('shared_space_invite', {
      spaceId: space.id,
      targetProfileId: viewerProfile.profileId,
      role: 'can_view',
    });
    assert.equal(hiredViewer.isError, false, hiredViewer.text);
    assert.equal(hiredViewer.data.member.role, 'can_view');

    const posted = await srv.tool('shared_space_post', {
      spaceId: space.id,
      kind: 'note',
      title: 'Welcome note',
      content: 'hello team',
    });
    assert.equal(posted.isError, false, posted.text);
    assert.equal(posted.data.item.authorProfileId, 'owner');
    assert.equal(posted.data.item.countsAsOwnerWord, false);

    const viewerPost = await srv.tool('shared_space_post', {
      spaceId: space.id,
      title: 'Viewer note',
      actorProfileId: viewerProfile.profileId,
    });
    assert.equal(viewerPost.isError, true, 'can_view cannot post');

    const ownerListed = await srv.tool('shared_space_list', {});
    assert.equal(ownerListed.isError, false, ownerListed.text);
    assert.ok(ownerListed.data.spaces.some((one) => one.id === space.id && one.role === 'owner'));

    const viewerListed = await srv.tool('shared_space_list', { profileId: viewerProfile.profileId });
    assert.equal(viewerListed.isError, false, viewerListed.text);
    assert.ok(viewerListed.data.spaces.some((one) => one.id === space.id && one.role === 'can_view'));

    // Inviting is owner-only over MCP too.
    const viewerInvite = await srv.tool('shared_space_invite', {
      spaceId: space.id,
      targetProfileId: 'owner',
      actorProfileId: viewerProfile.profileId,
    });
    assert.equal(viewerInvite.isError, true, 'only the owner can invite');

    // The shared space is the same SQLite data as the HTTP API.
    const overHttp = await srv.request(
      `/api/spaces/shared/${space.id}/items?profileId=${encodeURIComponent(viewerProfile.profileId)}`
    );
    assert.equal(overHttp.status, 200, overHttp.text);
    assert.equal(overHttp.body.count, 1);
    assert.equal(overHttp.body.items[0].title, 'Welcome note');

    // Unknown fields and missing required fields are refused.
    assert.equal((await srv.tool('shared_space_create', { name: 'X', extra: 1 })).isError, true);
    assert.equal((await srv.tool('shared_space_create', {})).isError, true);
    assert.equal((await srv.tool('shared_space_list', { extra: 1 })).isError, true);
    assert.equal((await srv.tool('shared_space_invite', {})).isError, true);
    assert.equal((await srv.tool('shared_space_post', {})).isError, true);
  } finally {
    await srv.cleanup();
  }
});

// ---------------------------------------------------------------------------
// SQLite restart persistence
// ---------------------------------------------------------------------------

test('Shared spaces, members, items and proposals persist across a server restart', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'my-apps-shared-'));
  let spaceId;
  let itemId;
  let proposalId;
  let memberId;

  const first = await startServer({ dir });
  try {
    const member = await createProfile(first, 'Persist Member');
    memberId = member.profileId;
    const space = await createSpace(first, 'Persist Space');
    spaceId = space.id;
    await invite(first, spaceId, memberId, 'can_use');

    const posted = await postItem(first, spaceId, memberId, {
      title: 'Saved note',
      content: 'kept in sqlite',
    });
    assert.equal(posted.status, 201, posted.text);
    itemId = posted.body.item.id;

    const proposalRes = await first.request(`/api/spaces/shared/${spaceId}/proposals`, {
      method: 'POST',
      body: { profileId: memberId, targetProfileId: 'owner', summary: 'Check the shared draft' },
    });
    assert.equal(proposalRes.status, 201, proposalRes.text);
    proposalId = proposalRes.body.proposal.id;
    assert.equal(proposalRes.body.proposal.countsAsOwnerWord, false);
    assert.equal(proposalRes.body.proposal.autoExecuted, false);
    assert.equal(proposalRes.body.proposal.requiresTargetApproval, true);
  } finally {
    await first.stop();
  }

  const second = await startServer({ dir });
  try {
    const listed = await second.request(
      `/api/spaces/shared?profileId=${encodeURIComponent(memberId)}`
    );
    assert.equal(listed.status, 200, listed.text);
    const found = listed.body.spaces.find((one) => one.id === spaceId);
    assert.ok(found, 'the shared space survives the restart');
    assert.equal(found.name, 'Persist Space');
    assert.equal(found.role, 'can_use');

    const items = await second.request(
      `/api/spaces/shared/${spaceId}/items?profileId=${encodeURIComponent(memberId)}`
    );
    assert.equal(items.status, 200, items.text);
    const note = items.body.items.find((one) => one.id === itemId);
    assert.ok(note, 'the shared item survives the restart');
    assert.equal(note.content, 'kept in sqlite');
    assert.equal(note.authorProfileId, memberId);

    const proposal = items.body.items.find((one) => one.id === proposalId);
    assert.ok(proposal, 'the proposal survives the restart');
    assert.equal(proposal.kind, 'proposal');
    assert.equal(proposal.countsAsOwnerWord, false);
    assert.equal(proposal.autoExecuted, false);
    assert.equal(proposal.requiresTargetApproval, true);
    assert.equal(proposal.targetProfileId, 'owner');
  } finally {
    await second.cleanup();
    rmSync(dir, { recursive: true, force: true });
  }
});
