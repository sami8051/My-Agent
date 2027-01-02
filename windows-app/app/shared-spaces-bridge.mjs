// Pure helpers for per-phone profile isolation and Muse-style Shared Spaces:
// strict profile and role validation, the safe forwarded profile header for
// the local My apps service, and a read-only spaces snapshot with a short
// timeout and graceful fallback. No Electron import and no secrets here.
export const SHARED_SPACE_ROLES = Object.freeze(['can_view', 'can_use', 'can_edit_code']);
export const DEFAULT_PROFILE_ID = 'owner';
export const PROFILE_HEADER = 'x-myagent-profile';
export const SPACES_SNAPSHOT_TIMEOUT_MS = 2500;

const PROFILE_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,47}$/;
export const MEMBER_PROFILE_PATTERN = /^member-[a-z0-9][a-z0-9_-]{0,40}$/;

/**
 * Strict profile id slug: 1 to 48 lowercase letters, digits, "_" or "-".
 * @param {unknown} id
 * @returns {boolean}
 */
export function validateProfileId(id) {
  return typeof id === 'string' && PROFILE_ID_PATTERN.test(id);
}

/**
 * True only for an isolated member profile id ("member-" plus 1 to 41
 * lowercase letters, digits, "_" or "-").
 * @param {unknown} id
 * @returns {boolean}
 */
export function isMemberProfileId(id) {
  return typeof id === 'string' && MEMBER_PROFILE_PATTERN.test(id);
}

/**
 * The one rule for a phone profile: the exact string "owner" or a member
 * profile id. All phone, gateway and access code uses this helper.
 * @param {unknown} id
 * @returns {boolean}
 */
export function isAllowedPhoneProfileId(id) {
  return id === DEFAULT_PROFILE_ID || isMemberProfileId(id);
}

/**
 * Strict Shared Spaces role.
 * @param {unknown} role
 * @returns {boolean}
 */
export function validateSharedSpaceRole(role) {
  return typeof role === 'string' && SHARED_SPACE_ROLES.includes(role);
}

/**
 * The only profile header the gateway may send upstream. A missing or
 * malformed profile fails closed (null): it never becomes the owner profile.
 * @param {{ profileId?: unknown } | null | undefined} phone
 * @returns {{ 'x-myagent-profile': string } | null}
 */
export function buildForwardedProfileHeader(phone) {
  const candidate = phone && typeof phone === 'object' ? phone.profileId : undefined;
  if (!isAllowedPhoneProfileId(candidate)) return null;
  return { [PROFILE_HEADER]: candidate };
}

const EMPTY_SNAPSHOT = Object.freeze({
  ok: false,
  profiles: [],
  shared: [],
  offline: true,
  error: 'Shared spaces are not available yet.',
});

function normalizeProfiles(json) {
  if (!json || typeof json !== 'object') return null;
  const list = Array.isArray(json.profiles) ? json.profiles : null;
  if (!list) return null;
  return list
    .filter((item) => item && typeof item === 'object' && validateProfileId(item.profileId))
    .map((item) => ({
      profileId: item.profileId,
      displayName:
        typeof item.displayName === 'string' && item.displayName.trim()
          ? item.displayName.trim()
          : item.profileId,
      role: item.role === 'owner' ? 'owner' : 'member',
    }));
}

function normalizeShared(json) {
  if (!json || typeof json !== 'object') return null;
  const list = Array.isArray(json.spaces)
    ? json.spaces
    : Array.isArray(json.shared)
      ? json.shared
      : Array.isArray(json.items)
        ? json.items
        : null;
  if (!list) return null;
  return list.filter((item) => item && typeof item === 'object');
}

/**
 * Read the profiles and shared spaces from the local My apps service.
 * Each read has a 2500 ms timeout. When the service is offline or older and
 * does not answer the shared route, the reply keeps the data it has and
 * reports `offline: true` instead of throwing.
 * @param {{ myAppsUrl?: string, myAppsKey?: string, fetchImpl?: typeof fetch }} [options]
 * @returns {Promise<{ ok: boolean, profiles: any[], shared: any[], offline: boolean, error?: string | null }>}
 */
export async function fetchSpacesSnapshot({ myAppsUrl, myAppsKey, fetchImpl } = {}) {
  if (typeof myAppsUrl !== 'string' || myAppsUrl.trim() === '') return { ...EMPTY_SNAPSHOT };
  if (typeof myAppsKey !== 'string' || myAppsKey === '') return { ...EMPTY_SNAPSHOT };
  const doFetch = typeof fetchImpl === 'function' ? fetchImpl : globalThis.fetch;
  if (typeof doFetch !== 'function') return { ...EMPTY_SNAPSHOT };
  const base = myAppsUrl.trim().replace(/\/+$/, '');
  const getJson = async (apiPath) => {
    const controller = new AbortController();
    let timer = null;
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => {
        try {
          controller.abort();
        } catch {
          // The abort only stops the fetch; the timeout answer is used either way.
        }
        resolve(null);
      }, SPACES_SNAPSHOT_TIMEOUT_MS);
      if (typeof timer.unref === 'function') timer.unref();
    });
    try {
      const answer = await Promise.race([
        Promise.resolve()
          .then(() =>
            doFetch(`${base}${apiPath}`, {
              method: 'GET',
              headers: {
                accept: 'application/json',
                authorization: `Bearer ${myAppsKey}`,
              },
              signal: controller.signal,
            }),
          )
          .then(async (res) => {
            if (!res || !res.ok) return null;
            if (typeof res.json !== 'function') return null;
            try {
              return await res.json();
            } catch {
              return null;
            }
          })
          .catch(() => null),
        timeout,
      ]);
      return answer && typeof answer === 'object' ? answer : null;
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  };
  const [profilesJson, sharedJson] = await Promise.all([
    getJson('/api/spaces/profiles'),
    getJson('/api/spaces/shared'),
  ]);
  const profiles = normalizeProfiles(profilesJson);
  const shared = normalizeShared(sharedJson);
  const ok = profiles !== null || shared !== null;
  if (!ok) return { ...EMPTY_SNAPSHOT };
  return {
    ok: true,
    profiles: profiles ?? [],
    shared: shared ?? [],
    offline: profiles === null || shared === null,
    error: null,
  };
}
