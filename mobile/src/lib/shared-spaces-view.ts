// Pure helpers for shared spaces and per-phone profiles (TASK-19-SHARED-SPACES).

export type SharedSpaceRole = 'can_view' | 'can_use' | 'can_edit_code';

export interface SpaceProfile {
  id: string;
  displayName: string;
  createdAt: string | null;
}

export interface SharedSpaceMember {
  profileId: string;
  displayName: string;
  role: SharedSpaceRole;
}

export interface SharedSpaceItem {
  id: string;
  kind: string;
  title: string;
  content: string;
  authorProfileId: string | null;
  authorName: string | null;
  createdAt: string | null;
}

export interface SharedSpaceSummary {
  id: string;
  name: string;
  description: string;
  createdAt: string | null;
  members: SharedSpaceMember[];
  items: SharedSpaceItem[];
}

export const SHARED_SPACE_NAME_MAX = 80;

export const SHARED_SPACE_ROLE_OPTIONS: ReadonlyArray<{
  id: SharedSpaceRole;
  label: string;
  hint: string;
}> = [
  { id: 'can_view', label: 'Can View', hint: 'Watch updates only' },
  { id: 'can_use', label: 'Can Use', hint: 'Add items, notes and check tasks' },
  { id: 'can_edit_code', label: 'Can Edit Code', hint: 'Edit or rebuild apps in this space' },
];

export const SHARED_SPACES_PRIVACY_NOTE =
  'Each phone keeps its own private chats, memory and accounts. Shared spaces only share what you place inside them and never share your Gmail, Calendar or passwords.';

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function optionalText(value: unknown): string | null {
  const text = textOf(value);
  return text ? text : null;
}

function isRole(value: unknown): value is SharedSpaceRole {
  return value === 'can_view' || value === 'can_use' || value === 'can_edit_code';
}

function parseRole(value: unknown): SharedSpaceRole {
  return isRole(value) ? value : 'can_view';
}

export function roleLabel(role: SharedSpaceRole): string {
  const option = SHARED_SPACE_ROLE_OPTIONS.find((item) => item.id === role);
  return option ? option.label : 'Can View';
}

export function validateSharedSpaceName(
  raw: unknown,
): { ok: true; name: string } | { ok: false; error: string } {
  const name = textOf(raw);
  if (name.length === 0) return { ok: false, error: 'Enter a name for the shared space.' };
  if (name.length > SHARED_SPACE_NAME_MAX) {
    return { ok: false, error: `Use ${SHARED_SPACE_NAME_MAX} characters or fewer for the name.` };
  }
  return { ok: true, name };
}

function parseProfile(value: unknown): SpaceProfile | null {
  const record = asRecord(value);
  if (!record) return null;
  const id = textOf(record.id);
  if (!id) return null;
  const displayName = textOf(record.displayName) || textOf(record.name) || 'Phone';
  return { id, displayName, createdAt: optionalText(record.createdAt) };
}

export function parseProfilesResponse(raw: unknown): SpaceProfile[] | null {
  let list: unknown;
  if (Array.isArray(raw)) list = raw;
  else {
    const record = asRecord(raw);
    if (!record || !Array.isArray(record.profiles)) return null;
    list = record.profiles;
  }
  const profiles: SpaceProfile[] = [];
  for (const entry of list as unknown[]) {
    const parsed = parseProfile(entry);
    if (parsed) profiles.push(parsed);
  }
  return profiles;
}

function parseMember(value: unknown): SharedSpaceMember | null {
  const record = asRecord(value);
  if (!record) return null;
  const profileId = textOf(record.profileId) || textOf(record.profile) || textOf(record.id);
  if (!profileId) return null;
  const displayName = textOf(record.displayName) || textOf(record.name) || profileId;
  return { profileId, displayName, role: parseRole(record.role) };
}

function parseItem(value: unknown): SharedSpaceItem | null {
  const record = asRecord(value);
  if (!record) return null;
  const id = textOf(record.id);
  if (!id) return null;
  return {
    id,
    kind: textOf(record.kind) || 'note',
    title: textOf(record.title) || 'Untitled',
    content: textOf(record.content),
    authorProfileId: optionalText(record.authorProfileId) || optionalText(record.authorId),
    authorName: optionalText(record.authorName),
    createdAt: optionalText(record.createdAt),
  };
}

export function parseSharedSpaceItems(raw: unknown): SharedSpaceItem[] | null {
  let list: unknown;
  if (Array.isArray(raw)) list = raw;
  else {
    const record = asRecord(raw);
    if (!record || !Array.isArray(record.items)) return null;
    list = record.items;
  }
  const items: SharedSpaceItem[] = [];
  for (const entry of list as unknown[]) {
    const parsed = parseItem(entry);
    if (parsed) items.push(parsed);
  }
  return items;
}

function parseMembers(raw: unknown): SharedSpaceMember[] {
  if (!Array.isArray(raw)) return [];
  const members: SharedSpaceMember[] = [];
  for (const entry of raw) {
    const parsed = parseMember(entry);
    if (parsed) members.push(parsed);
  }
  return members;
}

function parseSpace(value: unknown): SharedSpaceSummary | null {
  const record = asRecord(value);
  if (!record) return null;
  const id = textOf(record.id);
  if (!id) return null;
  const items = Array.isArray(record.items) ? parseSharedSpaceItems(record.items) ?? [] : [];
  return {
    id,
    name: textOf(record.name) || 'Untitled space',
    description: textOf(record.description),
    createdAt: optionalText(record.createdAt),
    members: parseMembers(record.members),
    items,
  };
}

export function parseSharedSpacesResponse(raw: unknown): SharedSpaceSummary[] | null {
  let list: unknown;
  if (Array.isArray(raw)) list = raw;
  else {
    const record = asRecord(raw);
    if (!record || !Array.isArray(record.spaces)) return null;
    list = record.spaces;
  }
  const spaces: SharedSpaceSummary[] = [];
  for (const entry of list as unknown[]) {
    const parsed = parseSpace(entry);
    if (parsed) spaces.push(parsed);
  }
  return spaces;
}

export function isOlderSpacesServer(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const status = (error as { status?: unknown }).status;
  return status === 404 || status === 405;
}
