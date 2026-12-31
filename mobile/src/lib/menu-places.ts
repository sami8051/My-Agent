// Pure rules for the places of the bottom menu: which routes belong to the
// menu, which place is active, the address of each place and what Back does.
// No React Native imports, so Node tests can check them.

import {
  BUILTIN_HREFS,
  isBuiltinEntry,
  type BuiltinEntry,
  type LayoutEntry,
} from './my-apps-layout.ts';

/** Goals left the bottom bar (TASK-18A 1) but stays a page of the menu (in "More"). */
export type GoalPlace = 'goals';
export type MenuPlace = 'chat' | GoalPlace | BuiltinEntry | `app:${string}`;
export type MenuRouteName = 'index' | GoalPlace | BuiltinEntry | 'app/[id]';
export type MenuHref = '/' | '/goals' | '/library' | '/todo' | `/app/${string}`;

/** Route names inside the tabs group. Every one is a place of the menu. */
export const MENU_ROUTE_NAMES: readonly MenuRouteName[] = [
  'index',
  'goals',
  'library',
  'todo',
  'app/[id]',
];

const BUILTIN_ROUTE_NAMES: readonly string[] = ['goals', 'library', 'todo'];

export function isMenuRouteName(name: string): name is MenuRouteName {
  return (MENU_ROUTE_NAMES as readonly string[]).includes(name);
}

/** The menu place of a route inside the tabs group, or null for anything else. */
export function menuPlaceForRoute(name: string, id?: unknown): MenuPlace | null {
  if (name === 'index') return 'chat';
  if (name === 'goals') return 'goals';
  if (isBuiltinEntry(name)) return name;
  if (name === 'app/[id]' && typeof id === 'string' && id.length > 0) {
    return `app:${id}`;
  }
  return null;
}

/** Route name and params for a menu place. */
export function menuRouteForPlace(place: MenuPlace): { name: MenuRouteName; params?: { id: string } } {
  if (place === 'chat') return { name: 'index' };
  if (place === 'goals') return { name: 'goals' };
  if (isBuiltinEntry(place)) return { name: place };
  return { name: 'app/[id]', params: { id: place.slice(4) } };
}

/** Address used to switch to a place of the menu without pushing a screen. */
export function menuHref(place: MenuPlace): MenuHref {
  if (place === 'chat') return '/';
  if (place === 'goals') return '/goals';
  if (isBuiltinEntry(place)) return BUILTIN_HREFS[place];
  return `/app/${place.slice(4)}`;
}

/** The menu place of a layout entry (a built-in screen or an app tab). */
export function menuPlaceForEntry(entry: LayoutEntry): MenuPlace {
  return isBuiltinEntry(entry) ? entry : (entry as `app:${string}`);
}

/**
 * Where Back goes from a place of the menu: every other place leads to Chat,
 * and Chat leaves the app (null).
 */
export function menuBackTarget(place: MenuPlace): 'chat' | null {
  return place === 'chat' ? null : 'chat';
}
