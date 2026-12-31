import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MENU_ROUTE_NAMES,
  isMenuRouteName,
  menuBackTarget,
  menuHref,
  menuPlaceForEntry,
  menuPlaceForRoute,
  menuRouteForPlace,
  type MenuPlace,
} from '../src/lib/menu-places.ts';

test('only the menu places count as menu routes; sub-pages do not', () => {
  for (const name of ['index', 'goals', 'library', 'todo', 'app/[id]']) {
    assert.equal(isMenuRouteName(name), true, name);
    assert.ok(MENU_ROUTE_NAMES.includes(name as never), name);
  }
  for (const name of ['settings', 'my-apps', 'feed', 'ideas', 'image', 'my-app/[id]', 'apps', 'message', 'artifact', 'goal/[id]']) {
    assert.equal(isMenuRouteName(name), false, name);
  }
});

test('a route maps to its menu place and back to the same route', () => {
  assert.equal(menuPlaceForRoute('index'), 'chat');
  assert.equal(menuPlaceForRoute('feed'), null);
  assert.equal(menuPlaceForRoute('ideas'), null);
  assert.equal(menuPlaceForRoute('goals'), 'goals');
  assert.equal(menuPlaceForRoute('library'), 'library');
  assert.equal(menuPlaceForRoute('todo'), 'todo');
  assert.equal(menuPlaceForRoute('app/[id]', 'abc-123'), 'app:abc-123');
  assert.equal(menuPlaceForRoute('my-app/[id]', 'abc-123'), null);
  assert.equal(menuPlaceForRoute('app/[id]', ''), null);
  assert.equal(menuPlaceForRoute('app/[id]'), null);
  assert.equal(menuPlaceForRoute('settings'), null);

  const places: MenuPlace[] = ['chat', 'goals', 'library', 'todo', 'app:abc-123'];
  for (const place of places) {
    const route = menuRouteForPlace(place);
    const id = route.params?.id;
    assert.equal(menuPlaceForRoute(route.name, id), place);
    assert.equal(isMenuRouteName(route.name), true);
  }
});

test('menu hrefs stay inside the tab group; app places use the menu route, not the sub-page', () => {
  assert.equal(menuHref('chat'), '/');
  assert.equal(menuHref('goals'), '/goals');
  assert.equal(menuHref('library'), '/library');
  assert.equal(menuHref('todo'), '/todo');
  assert.equal(menuHref('app:abc-123'), '/app/abc-123');
  assert.equal(menuHref('app:abc-123').startsWith('/my-app/'), false);
  assert.equal(menuPlaceForEntry('app:abc-123'), 'app:abc-123');
  assert.equal(menuPlaceForEntry('todo'), 'todo');
  assert.equal(menuPlaceForEntry('library'), 'library');
});

test('back from any place of the menu leads to Chat; back from Chat leaves the app', () => {
  const places: MenuPlace[] = ['chat', 'goals', 'library', 'todo', 'app:11111111-2222-4333-8444-555555555555'];
  for (const place of places) {
    assert.equal(menuBackTarget(place), place === 'chat' ? null : 'chat', place);
  }
});
