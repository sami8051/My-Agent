// Pure logic for TASK-18-ACCOUNT: the owner profile and account preferences
// (GET /api/session, PATCH /api/account), the first-steps onboarding flow
// (POST /api/onboarding/profile, /api/onboarding/suggestions,
// /api/account/model-setup, /api/account/welcome) and the change-access-key
// check. Rules mirror ../nod/src/server/account.ts, access.ts and
// onboarding-profile.ts.

import type {
  AccountSettings,
  AccountTheme,
  AccountUpdate,
  AccountUser,
  OnboardingProfile,
  ProfileCompanySize,
  ProfileJob,
  ProfileRole,
  ProfileScope,
  ProfileWhoFor,
  SessionCapabilities,
  SessionResponse,
} from '../api/types';
import { ApiError } from '../api/client.ts';
import { isolateBidi } from './bidi.ts';
import { truncate } from './format.ts';
import { OLDER_SERVER_MESSAGE } from './older-server.ts';

export const ACCOUNT_OLDER_SERVER_MESSAGE = OLDER_SERVER_MESSAGE;
export const ACCOUNT_READ_ERROR = 'Your profile could not be loaded. Try again.';
export const ACCOUNT_SAVE_ERROR = 'Your changes could not be saved. Try again.';
export const PROFILE_NAME_MAX = 80;
export const PROFILE_TEXT_MAX = 200;
export const ACCESS_KEY_MAX = 256;
export const NEW_KEY_SAVED_LINE = 'Your access key was changed on this phone.';
export const NEW_KEY_NOT_SAVED_LINE = 'The saved key was not changed.';

export const ACCOUNT_THEME_OPTIONS: ReadonlyArray<{ id: AccountTheme; label: string }> = [
  { id: 'system', label: 'System' },
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' },
];
export const TOOL_OUTPUT_RETENTION_OPTIONS = [0, 7, 30, 90] as const;

type Rec = Record<string, unknown>;

function rec(value: unknown): Rec | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Rec)
    : null;
}

function isTheme(value: unknown): value is AccountTheme {
  return value === 'light' || value === 'dark' || value === 'system';
}

function retentionDays(value: unknown): AccountSettings['toolOutputRetentionDays'] {
  return typeof value === 'number' && (TOOL_OUTPUT_RETENTION_OPTIONS as readonly number[]).includes(value)
    ? (value as AccountSettings['toolOutputRetentionDays'])
    : 0;
}

export interface SessionProfile {
  user: AccountUser | null;
  name: string;
  email: string | null;
  onboardingCompleted: boolean;
  theme: AccountTheme;
  traces: boolean;
  usageData: boolean;
  toolOutputRetentionDays: AccountSettings['toolOutputRetentionDays'];
  capabilities: SessionCapabilities;
}

/** Reads a GET /api/session answer without throwing on partial or older shapes. */
export function parseSession(raw: unknown): SessionProfile | null {
  const root = rec(raw);
  if (!root) return null;
  const userRaw = rec(root.user);
  const settings = rec(root.settings);
  if (!userRaw && !settings) return null;
  const caps = rec(root.capabilities);
  const user: AccountUser | null =
    userRaw && typeof userRaw.id === 'string' && userRaw.id
      ? {
          id: userRaw.id,
          name: typeof userRaw.name === 'string' ? userRaw.name : '',
          email: typeof userRaw.email === 'string' && userRaw.email ? userRaw.email : null,
          avatarUrl: typeof userRaw.avatarUrl === 'string' && userRaw.avatarUrl ? userRaw.avatarUrl : null,
        }
      : null;
  const name = typeof userRaw?.name === 'string' ? userRaw.name.trim() : '';
  return {
    user,
    name,
    email: typeof userRaw?.email === 'string' && userRaw.email ? userRaw.email : null,
    onboardingCompleted: settings?.onboardingCompleted === true,
    theme: isTheme(settings?.theme) ? settings.theme : 'system',
    traces: settings?.traces === true,
    usageData: settings?.usageData !== false,
    toolOutputRetentionDays: retentionDays(settings?.toolOutputRetentionDays),
    capabilities: {
      developer: caps?.developer === true,
      turnTraces: caps?.turnTraces === true,
      traces: caps?.traces === true,
      updatesEmail: caps?.updatesEmail === true,
    },
  };
}

/** True when the PC answered 404/405: an older server without these routes. */
export function isAccountOlderServer(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  return error.status === 404 || error.status === 405;
}

/** Plain words for a failed profile or account call. */
export function accountErrorMessage(error: unknown, fallback = ACCOUNT_READ_ERROR): string {
  if (isAccountOlderServer(error)) return ACCOUNT_OLDER_SERVER_MESSAGE;
  if (error instanceof ApiError) {
    if (error.status === 429) return 'Too many tries. Wait a moment and try again.';
    if (error.status === 401 || error.kind === 'auth') {
      return 'Wrong access key. Check the access key in My Agent and try again.';
    }
    return error.message || fallback;
  }
  return error instanceof Error && error.message.trim() ? error.message.trim() : fallback;
}

/** Short line under "Account & profile" in Settings. User names are bidi-isolated. */
export function profileSummaryLine(session: SessionProfile | null): string {
  if (!session) return 'Your profile, setup steps and access key.';
  const name = session.name ? truncate(session.name, 40) : '';
  const who = name ? `Signed in as ${isolateBidi(name)}.` : 'Signed in.';
  return `${who} ${session.onboardingCompleted ? 'Setup is complete.' : 'Setup steps are not finished yet.'}`;
}

/** One line that says whether the first-steps setup is finished. */
export function onboardingStatusLine(session: SessionProfile | null): string {
  if (!session) return ACCOUNT_READ_ERROR;
  return session.onboardingCompleted
    ? 'Your setup steps are complete. You can run them again at any time.'
    : 'Finish these steps so My Agent knows what to help you with first.';
}

export function validateProfileName(
  raw: string,
): { ok: true; value: string } | { ok: false; error: string } {
  const value = raw.replace(/\s+/g, ' ').trim();
  if (!value) return { ok: false, error: 'Enter a name.' };
  if (value.length > PROFILE_NAME_MAX) {
    return { ok: false, error: `Use ${PROFILE_NAME_MAX} characters or fewer.` };
  }
  return { ok: true, value };
}

/**
 * PATCH /api/account body for the engine accountUpdate schema. Only known
 * fields with valid values are sent, so a strict server never sees extra keys.
 */
export function accountUpdateBody(patch: {
  theme?: AccountTheme;
  onboardingCompleted?: boolean;
  usageData?: boolean;
  traces?: boolean;
  toolOutputRetentionDays?: number;
  teamBotsNotified?: boolean;
  teamBotsDismissed?: boolean;
  botsIntroSeen?: boolean;
}): AccountUpdate {
  const body: AccountUpdate = {};
  if (isTheme(patch.theme)) body.theme = patch.theme;
  if (patch.onboardingCompleted === true) body.onboardingCompleted = true;
  if (typeof patch.usageData === 'boolean') body.usageData = patch.usageData;
  if (typeof patch.traces === 'boolean') body.traces = patch.traces;
  if (
    typeof patch.toolOutputRetentionDays === 'number' &&
    (TOOL_OUTPUT_RETENTION_OPTIONS as readonly number[]).includes(patch.toolOutputRetentionDays)
  ) {
    body.toolOutputRetentionDays =
      patch.toolOutputRetentionDays as AccountSettings['toolOutputRetentionDays'];
  }
  if (patch.teamBotsNotified === true) body.teamBotsNotified = true;
  if (patch.teamBotsDismissed === true) body.teamBotsDismissed = true;
  if (patch.botsIntroSeen === true) body.botsIntroSeen = true;
  return body;
}

/** Body for PATCH /api/account with a new owner name. */
export function profileNameBody(
  raw: string,
): { ok: true; body: { name: string } } | { ok: false; error: string } {
  const checked = validateProfileName(raw);
  if (!checked.ok) return checked;
  return { ok: true, body: { name: checked.value } };
}

// --- First steps: onboarding profile choices (mirror ../nod/src/shared/onboarding.ts) ---

export const PROFILE_SCOPES: ReadonlyArray<{ id: ProfileScope; label: string }> = [
  { id: 'work', label: 'Mostly work' },
  { id: 'personal', label: 'Mostly personal life' },
  { id: 'both', label: 'Both' },
];

export const PROFILE_ROLES: ReadonlyArray<{ id: ProfileRole; label: string }> = [
  { id: 'owner', label: 'I run my own business' },
  { id: 'freelance', label: 'Freelance or consulting' },
  { id: 'agency', label: 'Agency' },
  { id: 'engineering', label: 'Engineering' },
  { id: 'product', label: 'Product or design' },
  { id: 'gtm', label: 'Sales, marketing or ops' },
  { id: 'manager', label: 'Manager or executive' },
  { id: 'student', label: 'Student' },
  { id: 'not_working', label: 'Not working right now' },
];

export const PROFILE_WHO_FOR: ReadonlyArray<{ id: ProfileWhoFor; label: string }> = [
  { id: 'me', label: 'For me' },
  { id: 'clients', label: 'For my clients' },
  { id: 'both', label: 'Both' },
];

export const PROFILE_COMPANY_SIZES: ReadonlyArray<{ id: ProfileCompanySize; label: string }> = [
  { id: 'solo', label: 'Just me' },
  { id: '2_10', label: '2–10' },
  { id: '11_100', label: '11–100' },
  { id: '101_1000', label: '101–1,000' },
  { id: '1000_plus', label: 'More than 1,000' },
];

export const PROFILE_JOBS: ReadonlyArray<{ id: ProfileJob; label: string }> = [
  { id: 'email', label: 'Stay on top of email and Slack' },
  { id: 'calendar', label: 'Manage my calendar' },
  { id: 'meetings', label: 'Prep my meetings and day' },
  { id: 'errands', label: 'Handle bookings and errands online' },
  { id: 'research', label: 'Research things for me' },
  { id: 'routines', label: 'Take care of recurring tasks' },
];

const BUSINESS_ROLES: ReadonlyArray<ProfileRole> = ['owner', 'freelance', 'agency'];

/** The server asks who the work is for only for work scopes with a business role. */
export function profileAsksWhoFor(
  scope: ProfileScope | undefined,
  roles: readonly ProfileRole[],
): boolean {
  return scope !== 'personal' && BUSINESS_ROLES.some((role) => roles.includes(role));
}

export interface ProfileDraft {
  scope?: ProfileScope;
  roles: ProfileRole[];
  roleText: string;
  whoFor?: ProfileWhoFor;
  companySize?: ProfileCompanySize;
  jobs: ProfileJob[];
  jobsText: string;
}

export const EMPTY_PROFILE_DRAFT: ProfileDraft = {
  roles: [],
  roleText: '',
  jobs: [],
  jobsText: '',
};

export function toggleChoice<T>(list: readonly T[], value: T, multiple: boolean): T[] {
  if (!multiple) return list.includes(value) && list.length === 1 ? [] : [value];
  return list.includes(value) ? list.filter((entry) => entry !== value) : [...list, value];
}

/** Removes answers that the server says are not applicable for this scope and roles. */
export function normalizeProfileDraft(draft: ProfileDraft): ProfileDraft {
  const roles =
    draft.scope !== 'personal'
      ? draft.roles.filter((role) => role !== 'student' && role !== 'not_working')
      : draft.roles;
  return {
    ...draft,
    roles,
    whoFor: profileAsksWhoFor(draft.scope, draft.roles) ? draft.whoFor : undefined,
    companySize: draft.scope === 'personal' ? undefined : draft.companySize,
  };
}

/** Plain-word problem with the draft, or null when it can be sent. */
export function validateOnboardingProfile(draft: ProfileDraft): string | null {
  if (!draft.roles.length) return 'Choose at least one role.';
  if (!draft.jobs.length) return 'Choose at least one task.';
  if (draft.scope === 'personal' && draft.roles.some((r) => r === 'student' || r === 'not_working')) {
    return 'Student and not working are not available for work profiles.';
  }
  if (draft.roleText.length > PROFILE_TEXT_MAX) {
    return `Role text must be ${PROFILE_TEXT_MAX} characters or fewer.`;
  }
  if (draft.jobsText.length > PROFILE_TEXT_MAX) {
    return `Task text must be ${PROFILE_TEXT_MAX} characters or fewer.`;
  }
  return null;
}

/** POST /api/onboarding/profile body, shaped for the engine zod schema. */
export function onboardingProfileBody(draft: ProfileDraft): OnboardingProfile {
  const clean = normalizeProfileDraft(draft);
  const body: OnboardingProfile = {
    roles: [...new Set(clean.roles)],
    jobs: [...new Set(clean.jobs)],
  };
  if (clean.scope) body.scope = clean.scope;
  const roleText = clean.roleText.trim();
  if (roleText) body.roleText = roleText;
  if (profileAsksWhoFor(clean.scope, clean.roles) && clean.whoFor) body.whoFor = clean.whoFor;
  if (clean.scope !== 'personal' && clean.companySize) body.companySize = clean.companySize;
  const jobsText = clean.jobsText.trim();
  if (jobsText) body.jobsText = jobsText;
  return body;
}

// --- Change access key ---

/** Trims the typed key and checks its shape before it is sent anywhere. */
export function newAccessKey(
  raw: string,
): { ok: true; value: string } | { ok: false; error: string } {
  const value = raw.trim();
  if (!value) return { ok: false, error: 'Enter the new access key.' };
  if (/\s/.test(value)) return { ok: false, error: 'Access keys have no spaces.' };
  if (value.length > ACCESS_KEY_MAX) {
    return { ok: false, error: `Use ${ACCESS_KEY_MAX} characters or fewer.` };
  }
  return { ok: true, value };
}

/** Plain words for a failed key test; the saved key stays in place. */
export function keyErrorMessage(error: unknown, fallback = ACCOUNT_READ_ERROR): string {
  if (isAccountOlderServer(error)) return ACCOUNT_OLDER_SERVER_MESSAGE;
  if (error instanceof ApiError) {
    if (error.status === 429 || error.kind === 'auth' && /too many/i.test(error.message)) {
      return `Too many wrong keys. Wait a moment and try again. ${NEW_KEY_NOT_SAVED_LINE}`;
    }
    if (error.status === 401 || error.kind === 'auth') {
      return `That access key is not correct. ${NEW_KEY_NOT_SAVED_LINE}`;
    }
    if (error.status === 403) {
      return `${error.message || 'This host is not permitted.'} ${NEW_KEY_NOT_SAVED_LINE}`;
    }
    return `${error.message || fallback} ${NEW_KEY_NOT_SAVED_LINE}`;
  }
  return `${error instanceof Error && error.message.trim() ? error.message.trim() : fallback} ${NEW_KEY_NOT_SAVED_LINE}`;
}

/** The session after a successful key change, ready for SecureStore. */
export function changedSession(baseUrl: string, key: string): { baseUrl: string; token: string } {
  return { baseUrl, token: key };
}

/** Normalizes the raw PATCH /api/account and /api/session test answers. */
export function sessionFromAnswer(raw: SessionResponse | unknown): SessionProfile | null {
  return parseSession(raw);
}
