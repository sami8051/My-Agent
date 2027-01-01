import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  SHARED_SPACES_PRIVACY_NOTE,
  SHARED_SPACE_NAME_MAX,
  SHARED_SPACE_ROLE_OPTIONS,
  isOlderSpacesServer,
  parseProfilesResponse,
  parseSharedSpaceItems,
  parseSharedSpacesResponse,
  roleLabel,
  validateSharedSpaceName,
  type SharedSpaceRole,
} from '../src/lib/shared-spaces-view.ts';

const root = new URL('..', import.meta.url);
const read = (rel: string) => fs.readFileSync(new URL(rel, root), 'utf8');

// ---------------------------------------------------------------------------
// 1. Constants and labels
// ---------------------------------------------------------------------------

test('role options are exactly the three tiers Can View, Can Use and Can Edit Code', () => {
  assert.deepEqual(SHARED_SPACE_ROLE_OPTIONS, [
    { id: 'can_view', label: 'Can View', hint: 'Watch updates only' },
    { id: 'can_use', label: 'Can Use', hint: 'Add items, notes and check tasks' },
    { id: 'can_edit_code', label: 'Can Edit Code', hint: 'Edit or rebuild apps in this space' },
  ]);
  assert.equal(roleLabel('can_view'), 'Can View');
  assert.equal(roleLabel('can_use'), 'Can Use');
  assert.equal(roleLabel('can_edit_code'), 'Can Edit Code');
  assert.equal(roleLabel('unknown' as SharedSpaceRole), 'Can View');
});

test('privacy note matches the exact wording', () => {
  assert.equal(
    SHARED_SPACES_PRIVACY_NOTE,
    'Each phone keeps its own private chats, memory and accounts. Shared spaces only share what you place inside them and never share your Gmail, Calendar or passwords.',
  );
  assert.equal(SHARED_SPACE_NAME_MAX, 80);
});

// ---------------------------------------------------------------------------
// 2. Validator and older-server check
// ---------------------------------------------------------------------------

test('validateSharedSpaceName accepts 1..80 characters after trim', () => {
  assert.deepEqual(validateSharedSpaceName('  Family plans  '), { ok: true, name: 'Family plans' });
  assert.deepEqual(validateSharedSpaceName('a'), { ok: true, name: 'a' });
  assert.deepEqual(validateSharedSpaceName('a'.repeat(80)), { ok: true, name: 'a'.repeat(80) });

  const empty = validateSharedSpaceName('   ');
  assert.equal(empty.ok, false);
  const tooLong = validateSharedSpaceName('a'.repeat(81));
  assert.equal(tooLong.ok, false);
  const notString = validateSharedSpaceName(null);
  assert.equal(notString.ok, false);
});

test('isOlderSpacesServer is true only for 404 and 405', () => {
  assert.equal(isOlderSpacesServer({ status: 404 }), true);
  assert.equal(isOlderSpacesServer({ status: 405 }), true);
  assert.equal(isOlderSpacesServer({ status: 500 }), false);
  assert.equal(isOlderSpacesServer({ status: 401 }), false);
  assert.equal(isOlderSpacesServer(null), false);
  assert.equal(isOlderSpacesServer(undefined), false);
  assert.equal(isOlderSpacesServer('404'), false);
});

// ---------------------------------------------------------------------------
// 3. Parsers
// ---------------------------------------------------------------------------

test('parseProfilesResponse reads arrays and wrapped answers defensively', () => {
  assert.deepEqual(parseProfilesResponse([{ id: 'p1', displayName: '  Sam  ' }]), [
    { id: 'p1', displayName: 'Sam', createdAt: null },
  ]);
  const wrapped = parseProfilesResponse({
    profiles: [
      { id: 'p2', name: 'Office', createdAt: '2027-01-01T00:00:00.000Z' },
      { id: '' },
      null,
      'nope',
    ],
  });
  assert.deepEqual(wrapped, [
    { id: 'p2', displayName: 'Office', createdAt: '2027-01-01T00:00:00.000Z' },
  ]);
  assert.equal(parseProfilesResponse(null), null);
  assert.equal(parseProfilesResponse({ profiles: 'nope' }), null);
});

test('parseSharedSpacesResponse reads spaces, members, roles and items', () => {
  assert.equal(parseSharedSpacesResponse(null), null);
  assert.equal(parseSharedSpacesResponse({}), null);

  const parsed = parseSharedSpacesResponse({
    spaces: [
      {
        id: 's1',
        name: '  Family plans  ',
        description: 'Trips and lists',
        members: [
          { profileId: 'p1', displayName: 'Sam phone', role: 'can_edit_code' },
          { id: 'p2', role: 'weird' },
          { profileId: '' },
        ],
        items: [{ id: 'i1', kind: 'note', title: 'Trip', content: 'Book a table' }],
      },
      { id: '' },
      { id: 's2' },
    ],
  });
  assert.ok(parsed);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0]?.id, 's1');
  assert.equal(parsed[0]?.name, 'Family plans');
  assert.equal(parsed[0]?.description, 'Trips and lists');
  assert.deepEqual(parsed[0]?.members, [
    { profileId: 'p1', displayName: 'Sam phone', role: 'can_edit_code' },
    { profileId: 'p2', displayName: 'p2', role: 'can_view' },
  ]);
  assert.deepEqual(parsed[0]?.items, [
    {
      id: 'i1',
      kind: 'note',
      title: 'Trip',
      content: 'Book a table',
      authorProfileId: null,
      authorName: null,
      createdAt: null,
    },
  ]);
  assert.equal(parsed[1]?.name, 'Untitled space');
  assert.deepEqual(parsed[1]?.members, []);
  assert.deepEqual(parsed[1]?.items, []);
});

test('parseSharedSpaceItems reads arrays and wrapped answers', () => {
  const list = parseSharedSpaceItems({ items: [{ id: 'i1', title: 'Note' }, { id: '' }] });
  assert.ok(list);
  assert.equal(list.length, 1);
  assert.equal(list[0]?.kind, 'note');
  assert.equal(list[0]?.title, 'Note');
  assert.equal(list[0]?.content, '');
  assert.equal(parseSharedSpaceItems(null), null);
  assert.deepEqual(parseSharedSpaceItems([]), []);
});

// ---------------------------------------------------------------------------
// 4. API client routes
// ---------------------------------------------------------------------------

test('client exposes every shared spaces method with the expected routes and bodies', () => {
  const client = read('src/api/client.ts');
  assert.ok(client.includes('getSpaceProfiles('));
  assert.ok(client.includes("this.request<unknown>('/api/profiles'"));
  assert.ok(client.includes('createSpaceProfile(displayName: string'));
  assert.ok(client.includes('body: { displayName }'));
  assert.ok(client.includes('getSharedSpaces('));
  assert.ok(client.includes("this.request<unknown>('/api/shared-spaces'"));
  assert.ok(client.includes('createSharedSpace('));
  assert.ok(client.includes('deleteSharedSpace(id: string)'));
  assert.ok(client.includes('`/api/shared-spaces/${encodeURIComponent(id)}`'));
  assert.ok(client.includes('inviteSharedSpaceMember('));
  assert.ok(client.includes('`/api/shared-spaces/${encodeURIComponent(spaceId)}/members`'));
  assert.ok(client.includes('updateSharedSpaceMemberRole('));
  assert.ok(
    client.includes(
      '`/api/shared-spaces/${encodeURIComponent(spaceId)}/members/${encodeURIComponent(profileId)}`',
    ),
  );
  assert.ok(client.includes('removeSharedSpaceMember(spaceId: string, profileId: string)'));
  assert.ok(client.includes('getSharedSpaceItems(spaceId: string'));
  assert.ok(client.includes('postSharedSpaceItem('));
  assert.ok(client.includes('`/api/shared-spaces/${encodeURIComponent(spaceId)}/items`'));
  assert.ok(client.includes('body: { profileId: input.profileId, role: input.role }'));
  assert.ok(client.includes('body: { role }'));
  assert.ok(client.includes('body: { kind: input.kind, title: input.title, content: input.content }'));
});

// ---------------------------------------------------------------------------
// 5. Screen source checks
// ---------------------------------------------------------------------------

test('spaces screen has title, privacy banner, create card, role tiers, confirmations and older-server message', () => {
  const screen = read('src/app/spaces.tsx');
  assert.ok(screen.includes('title="Shared spaces"'));
  assert.ok(screen.includes('SHARED_SPACES_PRIVACY_NOTE'));
  assert.ok(screen.includes('label="Space name"'));
  assert.ok(screen.includes('label="Create"'));
  assert.ok(screen.includes('label="Remove member"'));
  assert.ok(screen.includes('label="Delete space"'));
  assert.ok(screen.includes('label="Invite"'));

  // Begin with: role selector uses all three options from the shared constant.
  assert.ok(screen.includes('SHARED_SPACE_ROLE_OPTIONS.map'));
  assert.ok(screen.includes('<ChoiceChip'));
  assert.ok(screen.includes('option.label'));
  assert.ok(screen.includes('member.role === option.id'));

  // Remove member and delete space ask for confirmation first.
  assert.ok(screen.includes("alert(\n      'Remove member?'"));
  assert.ok(screen.includes('confirmRemoveMember(space, member)'));
  assert.ok(screen.includes('confirmDeleteSpace(space)'));
  assert.ok(screen.includes('style: \'destructive\''));

  // Graceful older-server message on 404/405.
  assert.ok(screen.includes('isOlderSpacesServer'));
  assert.ok(screen.includes('OLDER_SERVER_MESSAGE'));

  // Never put KeyboardAvoider inside Sheet; no TODOs and no logging.
  assert.equal(/<Sheet[\s\S]*?KeyboardAvoider[\s\S]*?<\/Sheet>/.test(screen), false);
  assert.equal(/TODO|FIXME/.test(screen), false);
  assert.equal(/console\.(log|warn|error|debug)/.test(screen), false);
  assert.ok(read('src/lib/shared-spaces-view.ts').includes('export interface SharedSpaceSummary'));
  assert.equal(/TODO|FIXME/.test(read('src/lib/shared-spaces-view.ts')), false);
});

test('settings has the Shared spaces row with the exact copy and route', () => {
  const settings = read('src/app/settings.tsx');
  assert.ok(settings.includes('<Heading>Shared spaces</Heading>'));
  assert.ok(
    settings.includes(
      'Separate spaces per phone and shared spaces with Can View, Can Use or Can Edit Code',
    ),
  );
  assert.ok(settings.includes('label="Shared spaces"'));
  assert.ok(settings.includes("router.push('/spaces')"));
  assert.ok(fs.existsSync(new URL('src/app/spaces.tsx', root)));
});

// ---------------------------------------------------------------------------
// 6. Version 1.9.9 (versionCode 49)
// ---------------------------------------------------------------------------

test('version is 1.9.9 (versionCode 49) in package.json, app.json and build.gradle', () => {
  const pkg = JSON.parse(read('package.json')) as { version: string };
  assert.equal(pkg.version, '1.9.9');
  const appJson = JSON.parse(read('app.json')) as {
    expo: { version: string; android: { versionCode: number } };
  };
  assert.equal(appJson.expo.version, '1.9.9');
  assert.equal(appJson.expo.android.versionCode, 49);
  const gradle = read('android/app/build.gradle');
  assert.ok(gradle.includes('versionCode 49'));
  assert.ok(gradle.includes('versionName "1.9.9"'));
});
