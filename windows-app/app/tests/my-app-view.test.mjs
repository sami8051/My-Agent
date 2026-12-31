import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { checkAppViewRect, roundAppViewArea, roundAppViewRect } from '../my-apps-rect.mjs';
import { nodDir } from './helpers.mjs';

const read = (rel) => readFileSync(join(nodDir(), rel), 'utf8');
const view = { x: 260, y: 72, width: 700, height: 500 };
const base = { rect: view, windowWidth: 1000, windowHeight: 640, sidebarRight: 260, barBottom: 72, controlsWidth: 138, controlsHeight: 48 };

test('the app view rectangle rule keeps the view inside the page and away from menus and window buttons', () => {
  assert.deepEqual(checkAppViewRect(base), { ok: true, bounds: view });
  assert.equal(checkAppViewRect({ ...base, rect: { ...view, x: 259 } }).reason, 'sidebar');
  assert.equal(checkAppViewRect({ ...base, rect: { ...view, y: 71 } }).reason, 'bar');
  assert.equal(checkAppViewRect({ ...base, rect: { ...view, width: 742 } }).reason, 'outside');
  assert.equal(checkAppViewRect({ ...base, rect: { ...view, x: -1 } }).reason, 'outside');
  assert.equal(checkAppViewRect({ ...base, rect: { ...view, height: 570 } }).reason, 'outside');
  assert.equal(checkAppViewRect({ ...base, rect: { ...view, x: 1.5 } }).reason, 'whole');
  assert.equal(checkAppViewRect({ ...base, rect: { ...view, width: 0 } }).reason, 'size');
  assert.equal(checkAppViewRect({ ...base, rect: null }).reason, 'rect');
  // A page that starts at the top may not cover the window buttons at the right of the title bar.
  const top = { ...base, sidebarRight: 0, barBottom: 0, rect: { x: 0, y: 0, width: 900, height: 100 } };
  assert.equal(checkAppViewRect(top).reason, 'controls');
  assert.equal(checkAppViewRect({ ...top, rect: { x: 0, y: 0, width: 800, height: 100 } }).ok, true);
  // The collapsed side menu takes less room.
  assert.equal(checkAppViewRect({ ...base, sidebarRight: 86, rect: { x: 90, y: 72, width: 700, height: 400 } }).ok, true);
});

test('one pixel at the right and lower edge is clamped, more is refused', () => {
  assert.deepEqual(checkAppViewRect({ ...base, rect: { ...view, width: 741 } }), {
    ok: true,
    bounds: { ...view, width: 740 },
  });
  assert.deepEqual(checkAppViewRect({ ...base, rect: { ...view, height: 569 } }), {
    ok: true,
    bounds: { ...view, height: 568 },
  });
  assert.equal(checkAppViewRect({ ...base, rect: { ...view, width: 742 } }).reason, 'outside');
  assert.equal(checkAppViewRect({ ...base, rect: { ...view, height: 570 } }).reason, 'outside');
  // One pixel at the left or upper edge is still refused.
  assert.equal(checkAppViewRect({ ...base, rect: { ...view, x: -1 } }).reason, 'outside');
  assert.equal(checkAppViewRect({ ...base, rect: { ...view, y: -1 } }).reason, 'outside');
});

test('fractional page values round once on both sides at zoom 0.8 to 1.5 and screen scale 100, 125 and 150 percent', () => {
  for (const scale of [1, 1.25, 1.5]) {
    for (const zoom of [0.8, 0.9, 1, 1.1, 1.25, 1.29, 1.4, 1.5]) {
      // Window content bounds are DIP whole numbers. At a fractional display
      // scale the page viewport can be one CSS pixel larger, and DOM edges are
      // fractional.
      const content = { width: Math.floor(1050 * 1), height: Math.floor(646 * 1) };
      const cssWidth = Math.ceil(content.width / zoom) + (scale === 1 ? 0 : 1);
      const cssHeight = Math.ceil(content.height / zoom) + (scale === 1 ? 0 : 1);
      const sidebarRight = cssWidth * 0.2471;
      const barBottom = 71.4;
      const rect = {
        x: sidebarRight,
        y: barBottom,
        width: cssWidth - sidebarRight,
        height: cssHeight - barBottom,
      };
      const check = checkAppViewRect({
        rect: roundAppViewRect(rect, zoom),
        windowWidth: content.width,
        windowHeight: content.height,
        sidebarRight: roundAppViewArea(sidebarRight, zoom),
        barBottom: roundAppViewArea(barBottom, zoom),
        controlsWidth: roundAppViewArea(0, zoom),
        controlsHeight: roundAppViewArea(0, zoom),
        edge: Math.ceil(zoom) + 1,
      });
      assert.equal(check.ok, true, `zoom ${zoom} scale ${scale}: ${check.reason}`);
      assert.ok(check.bounds.x >= roundAppViewArea(sidebarRight, zoom), `x at zoom ${zoom}`);
      assert.ok(check.bounds.y >= roundAppViewArea(barBottom, zoom), `y at zoom ${zoom}`);
      assert.ok(check.bounds.x + check.bounds.width <= content.width, `right at zoom ${zoom}`);
      assert.ok(check.bounds.y + check.bounds.height <= content.height, `bottom at zoom ${zoom}`);
      assert.ok(check.bounds.width > 0 && check.bounds.height > 0);
    }
  }
});

test('an opened app has its own route below the bar, with Back, app name and menu', () => {
  const page = read('src/web/components/my-app-view.tsx');
  assert.match(page, /data-app-view-bar/);
  assert.match(page, /aria-label="Back"[\s\S]{0,120}<span>Back<\/span>/);
  assert.match(page, /aria-live="polite">\{name\}<\/h1>/);
  assert.match(page, /aria-label="App menu"/);
  assert.match(page, />\s*Open in Library\s*</);
  assert.match(page, />\s*Reload\s*</);
  assert.match(page, /role="alert"/);
  assert.match(page, />\s*Try again\s*</);
  assert.match(page, />\s*Back\s*</);
  assert.match(page, /new ResizeObserver/);
  assert.match(page, /bridge\.apps\s*\.setRect\(/);
  assert.match(page, /shellOverlayOpen\(\)/);
  assert.match(page, /event\.altKey && event\.key === 'ArrowLeft'/);
  assert.match(page, /bridge\.apps\.onClosed/);
  const lib = read('src/web/lib/my-app-view.ts');
  assert.match(lib, /data-app-focus/);
  assert.match(lib, /export function appViewPath/);
  assert.match(lib, /export function appIdFromPath/);
  assert.match(lib, /role="dialog"[\s\S]*role="menu"/);
  const workspace = read('src/web/workspace.tsx');
  assert.match(workspace, /appViewId && <MyAppView key=\{appViewId\} id=\{appViewId\} \/>/);
  assert.match(workspace, /!pagesWithOwnHeader\.has\(path\) && !appViewId/);
  const css = read('src/web/components/my-app-view.css');
  assert.match(css, /\.main-workspace:has\(> \.my-app-view-route\)/);
  assert.match(css, /flex-direction: column/);
});

test('every way into an app goes to its route and Back returns to the card that was pressed', () => {
  const lib = read('src/web/lib/my-apps.ts');
  assert.match(lib, /export function openMyApp\(id: string, trigger\?: HTMLElement \| null\)/);
  assert.match(lib, /navigate\(appViewPath\(id\), undefined, \{ state: \{ myAppFrom: from, myAppFocus: focus \} \}\)/);
  assert.equal(/bridge\.apps\.open\(/.test(lib), false, 'the library must not open the view directly');
  const card = read('src/web/components/app-card.tsx');
  assert.match(card, /data-app-focus=\{`app-\$\{card\.appId\}`\}/);
  assert.match(card, /openMyApp\(card\.appId, event\.currentTarget\)/);
  const library = read('src/web/pages/library.tsx');
  assert.match(library, /openMyApp\(app\.id, trigger \?\? null\)/);
  assert.equal(/apps\.open\(/.test(library), false);
  assert.equal(/setOpened|ma-app-open/.test(library), false, 'no second app place in the Library');
  const myApps = read('src/web/pages/my-apps.tsx');
  assert.match(myApps, /openMyApp\(app\.id, trigger \?\? null\)/);
  const navigation = read('src/web/lib/navigation.ts');
  assert.match(navigation, /options\?: \{ state\?: Record<string, unknown> \}/);
  assert.match(navigation, /\.\.\.\(options\?\.state \?\? \{\}\)/);
  const page = read('src/web/components/my-app-view.tsx');
  assert.match(page, /appViewBackTarget\(state\)/);
  assert.match(page, /focusAppTrigger\(focus\)/);
  assert.match(page, /window\.history\.back\(\)/);
  assert.match(page, /navigate\('\/my-apps'\)/);
});

test('the main process lays the view exactly over the measured page area and never over the side menu or bar', () => {
  const main = read('desktop/main/main.mjs');
  assert.equal(main.includes('function layoutAppView'), false, 'the old full-width layout is gone');
  assert.match(main, /from '\.\/myagent\/my-apps-rect\.mjs'/);
  assert.match(main, /sidebarRight/);
  assert.match(main, /barBottom/);
  assert.match(main, /controlsWidth/);
  assert.match(main, /getZoomFactor\(\)/);
  assert.match(main, /myagent:apps:rect/);
  assert.match(main, /myagent:apps:reload/);
  assert.match(main, /state\.view\.webContents\.focus\(\)/);
  assert.match(main, /setAppViewVisible\(state, false\)/);
  assert.match(main, /onClose: \(reason\) => closeMyAppView\(reason === 'back' \? 'back' : 'escape'\)/);
  assert.match(main, /engineWindow\.webContents\.focus\(\)/);
  assert.match(main, /import \{ checkAppViewRect, roundAppViewArea, roundAppViewRect \} from '\.\/myagent\/my-apps-rect\.mjs'/);
  assert.match(main, /const scaled = roundAppViewRect\(rect, zoom\)/);
  assert.match(main, /const sidebarRight = roundAppViewArea\(areas\.sidebarRight, zoom\)/);
  assert.match(main, /edge: Math\.ceil\(zoom\) \+ 1/);
  assert.equal(/Math\.ceil\(side|Math\.ceil\(top|Math\.ceil\(\(Number\(areas/.test(main), false, 'no second rounding of page margins');
  assert.match(main, /The app view was refused: \$\{check\.reason\}/);
  assert.match(main, /return \{ ok: false, reason: check\.reason \}/);
  const appPage = read('src/web/components/my-app-view.tsx');
  assert.equal(/Math\.round\(box\./.test(appPage), false, 'the page sends its measured values without rounding');
  assert.match(appPage, /result\.ok !== false \|\| result\.reason === 'stale'/);
  assert.match(appPage, /now - refusedSinceRef\.current < 600/);
  assert.match(appPage, /The app could not be shown in this window\. Try again, or go back\./);
  // A refused view shows Try again, and a window size change measures and tries again.
  assert.match(appPage, /refusedErrorRef\.current = true/);
  assert.match(appPage, /if \(status !== 'error' \|\| !refusedErrorRef\.current\) return;/);
  assert.match(appPage, /window\.addEventListener\('resize', again\)/);
  assert.match(appPage, /new ResizeObserver\(again\)/);
  assert.equal(/__rectLog/.test(appPage), false, 'no debug log in the app view page');
  const rectSource = readFileSync(new URL('../my-apps-rect.mjs', import.meta.url), 'utf8');
  assert.match(rectSource, /export function roundAppViewRect/);
  assert.match(rectSource, /export function roundAppViewArea/);
  const preload = read('desktop/preload/engine.cjs');
  assert.match(preload, /setRect: \(payload\) => invoke\('myagent:apps:rect', payload\)/);
  assert.match(preload, /reload: \(id\) => invoke\('myagent:apps:reload', id\)/);
  const rectModule = join(nodDir(), 'desktop/main/myagent/my-apps-rect.mjs');
  assert.equal(existsSync(rectModule), true);
});
