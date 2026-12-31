import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DOUBLE_TAP_ZOOM,
  MAX_IMAGE_CACHE_BYTES,
  MAX_MEGAPIXELS,
  MAX_ZOOM,
  MIN_ZOOM,
  buildPictureRow,
  clampTranslation,
  clampZoom,
  SINGLE_TAP_AFTER_DOUBLE_TAP_MS,
  TAP_MAX_DISTANCE,
  detectImageKind,
  deviceIsLandscape,
  doubleTapTransform,
  dragLimits,
  fitPictureFrame,
  fitScale,
  galleryFileName,
  imageCacheFileName,
  imageDimensions,
  limitDisplaySize,
  singleTapTogglesBars,
  tapHitsPicture,
  planCacheEviction,
  rowNeighbours,
  softClamp,
  stepZoom,
  svgDimensions,
  svgIsSelfContained,
  zoomAroundPoint,
} from '../src/lib/image-viewer.ts';

function bytes(values: number[]): Uint8Array {
  return new Uint8Array(values);
}

function ascii(text: string): number[] {
  return [...text].map((char) => char.charCodeAt(0));
}

test('zoom is limited between 1x and 6x', () => {
  assert.equal(MIN_ZOOM, 1);
  assert.equal(MAX_ZOOM, 6);
  assert.equal(clampZoom(0.2), 1);
  assert.equal(clampZoom(9), 6);
  assert.equal(clampZoom(2.5), 2.5);
  assert.equal(clampZoom(Number.NaN), 1);
  assert.equal(stepZoom(1, 1), 1.5);
  assert.equal(stepZoom(5.8, 1), 6);
  assert.equal(stepZoom(1, -1), 1);
  assert.equal(stepZoom(3, -1), 2.5);
});

test('fit scale fills the viewport and drag limits stay inside the picture', () => {
  assert.equal(fitScale(400, 800, 800, 400), 0.5);
  // At fit zoom nothing can move.
  assert.deepEqual(dragLimits(400, 800, 400, 200, 1), { maxX: 0, maxY: 0 });
  // At 2x, half of the overflow on each side.
  assert.deepEqual(dragLimits(400, 800, 400, 200, 2), { maxX: 200, maxY: 0 });
  assert.deepEqual(clampTranslation(500, -40, { maxX: 200, maxY: 0 }), { x: 200, y: 0 });
  assert.deepEqual(clampTranslation(-30, 20, { maxX: 200, maxY: 50 }), { x: -30, y: 20 });
  // Soft limits let the finger pass but with resistance.
  assert.equal(softClamp(50, 200), 50);
  assert.equal(softClamp(210, 200, 0.5), 205);
  assert.equal(softClamp(-210, 200, 0.5), -205);
});

test('the picture point under the fingers stays under them', () => {
  const box = { viewportWidth: 400, viewportHeight: 300, fittedWidth: 400, fittedHeight: 200 };
  const start = { scale: 1, x: 0, y: 0 };
  const focal = { x: 80, y: 40 };
  const next = zoomAroundPoint(start, 2, focal, box);
  const contentBefore = { x: (focal.x - start.x) / start.scale, y: (focal.y - start.y) / start.scale };
  const contentAfter = { x: (focal.x - next.x) / next.scale, y: (focal.y - next.y) / next.scale };
  assert.ok(Math.abs(contentBefore.x - contentAfter.x) < 1e-9);
  assert.ok(Math.abs(contentBefore.y - contentAfter.y) < 1e-9);
  // Without room to drag, the limits win instead of moving the picture away.
  const clamped = zoomAroundPoint(start, 2, { x: 400, y: 400 }, { viewportWidth: 400, viewportHeight: 800, fittedWidth: 400, fittedHeight: 300 });
  assert.deepEqual(clamped, { scale: 2, x: -200, y: 0 });
  // Zoom is still capped.
  assert.equal(zoomAroundPoint(start, 99, focal, box).scale, MAX_ZOOM);
});

test('double tap goes to 2.5x at that place and back to fit', () => {
  const box = { viewportWidth: 400, viewportHeight: 800, fittedWidth: 400, fittedHeight: 300 };
  const zoomed = doubleTapTransform({ scale: 1, x: 0, y: 0 }, { x: 60, y: 30 }, box);
  assert.equal(zoomed.scale, DOUBLE_TAP_ZOOM);
  assert.ok(zoomed.x < 0);
  const back = doubleTapTransform(zoomed, { x: 60, y: 30 }, box);
  assert.deepEqual(back, { scale: 1, x: 0, y: 0 });
});

test('the row starts at the tapped picture and keeps current plus two neighbours', () => {
  const items = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }, { id: 'e' }];
  const row = buildPictureRow(items, 'c');
  assert.equal(row.index, 2);
  assert.deepEqual(row.items.map((item) => item.id), ['a', 'b', 'c', 'd', 'e']);
  assert.deepEqual(buildPictureRow(items, 'z'), { items: [], index: -1 });
  assert.deepEqual(rowNeighbours(0, 5), [0, 1]);
  assert.deepEqual(rowNeighbours(2, 5), [1, 2, 3]);
  assert.deepEqual(rowNeighbours(4, 5), [3, 4]);
  assert.deepEqual(rowNeighbours(0, 1), [0]);
  assert.deepEqual(rowNeighbours(9, 5), []);
  assert.deepEqual(rowNeighbours(2, 5, 2), [0, 1, 2, 3, 4]);
});

test('cache clean-up removes the oldest files first and keeps at most 200 MB', () => {
  assert.equal(MAX_IMAGE_CACHE_BYTES, 200 * 1024 * 1024);
  const files = [
    { key: 'new', size: 60, modified: 300 },
    { key: 'old', size: 60, modified: 100 },
    { key: 'mid', size: 60, modified: 200 },
  ];
  const plan = planCacheEviction(files, 100);
  assert.deepEqual(plan.remove, ['old', 'mid']);
  assert.deepEqual(plan.keep, ['new']);
  assert.equal(plan.keptBytes, 60);
  assert.equal(plan.removedBytes, 120);

  const fits = planCacheEviction(files, 170);
  assert.deepEqual(fits.remove, ['old']);
  assert.equal(fits.keptBytes, 120);

  // Keeping exactly the limit is allowed.
  const exact = planCacheEviction(files, 180);
  assert.deepEqual(exact.remove, []);
  assert.deepEqual(planCacheEviction(files, 999).remove, []);

  // One file larger than the limit cannot stay.
  const huge = planCacheEviction([{ key: 'huge', size: 500, modified: 1 }, { key: 'tiny', size: 10, modified: 2 }], 200);
  assert.deepEqual(huge.remove, ['huge']);
  assert.deepEqual(huge.keep, ['tiny']);
});

test('a cache file name holds only the picture id and extension, never a key', () => {
  const name = imageCacheFileName('../../secret?token=abc', '..JPG/');
  assert.ok(!name.includes('/'));
  assert.ok(!name.includes('?'));
  assert.ok(!name.includes('='));
  assert.ok(name.endsWith('.jpg'));
  assert.match(imageCacheFileName('1234-abcd', 'png'), /^img-1234-abcd\.png$/);
});

test('save name uses the picture name, clean base and right extension with (2) when taken', () => {
  assert.equal(galleryFileName('Sunset over the sea.jpg', 'webp'), 'Sunset over the sea.webp');
  assert.equal(galleryFileName('  report: final?.PNG  ', 'png'), 'report final.png');
  assert.equal(galleryFileName('../../secret/photo.jpeg', 'jpg'), 'photo.jpg');
  assert.equal(galleryFileName('... .jpg', 'jpg'), 'picture.jpg');
  assert.equal(galleryFileName('', 'jpg'), 'picture.jpg');
  const taken = new Set(['photo.jpg', 'photo (2).jpg']);
  assert.equal(galleryFileName('photo.jpg', 'jpg', (name) => taken.has(name)), 'photo (3).jpg');
  assert.equal(galleryFileName('photo.png', 'jpg'), 'photo.jpg');
  assert.equal(galleryFileName('a/b\\c', 'png'), 'c.png');
});

test('a picture frame takes the picture shape and fits inside the box', () => {
  assert.deepEqual(fitPictureFrame({ imageWidth: 1000, imageHeight: 500, maxWidth: 300, maxHeight: 300 }), {
    width: 300,
    height: 150,
  });
  assert.deepEqual(fitPictureFrame({ imageWidth: 500, imageHeight: 1000, maxWidth: 300, maxHeight: 300 }), {
    width: 150,
    height: 300,
  });
  assert.deepEqual(fitPictureFrame({ imageWidth: 0, imageHeight: 0, maxWidth: 200, maxHeight: 100 }), {
    width: 200,
    height: 100,
  });
  assert.deepEqual(fitPictureFrame({ imageWidth: 100, imageHeight: 100, maxWidth: 0, maxHeight: 100 }), {
    width: 0,
    height: 0,
  });
});

test('a single tap does not toggle the bars right after a double tap or a swipe', () => {
  assert.equal(TAP_MAX_DISTANCE, 12);
  assert.equal(singleTapTogglesBars(0, 1000), true);
  assert.equal(singleTapTogglesBars(1000, 1000 + SINGLE_TAP_AFTER_DOUBLE_TAP_MS - 1), false);
  assert.equal(singleTapTogglesBars(1000, 1000 + SINGLE_TAP_AFTER_DOUBLE_TAP_MS), true);
});

test('only a tap on the picture and outside the bars toggles the bars', () => {
  const base = {
    viewportWidth: 400,
    viewportHeight: 800,
    fittedWidth: 400,
    fittedHeight: 400,
    scale: 1,
    translateX: 0,
    translateY: 0,
    barsVisible: true,
    topBarHeight: 56,
    bottomBarHeight: 60,
  };
  // Picture fills x 0..400 and y 200..600.
  assert.equal(tapHitsPicture({ ...base, x: 200, y: 400 }), true);
  assert.equal(tapHitsPicture({ ...base, x: 200, y: 100 }), false, 'black area above the picture');
  assert.equal(tapHitsPicture({ ...base, x: 200, y: 700 }), false, 'black area below the picture');
  assert.equal(tapHitsPicture({ ...base, x: 10, y: 400 }), true);

  // Bars over the picture: a tap there must not toggle the bars.
  const tall = { ...base, fittedHeight: 800 }; // picture fills y 0..800
  assert.equal(tapHitsPicture({ ...tall, x: 200, y: 400 }), true);
  assert.equal(tapHitsPicture({ ...tall, x: 200, y: 20 }), false, 'top bar');
  assert.equal(tapHitsPicture({ ...tall, x: 200, y: 790 }), false, 'bottom bar');
  // With the bars hidden, the top of the picture shows them again.
  assert.equal(tapHitsPicture({ ...tall, barsVisible: false, x: 200, y: 20 }), true);

  // Zoomed and moved picture: its visible frame moves with the transform.
  const zoomed = { ...base, scale: 2, translateX: -200, translateY: 0 };
  // Picture is 800 x 800 at x = (400-800)/2 - 200 = -400..400, y = 0..800.
  assert.equal(tapHitsPicture({ ...zoomed, x: 100, y: 400 }), true);
  assert.equal(tapHitsPicture({ ...zoomed, x: 430, y: 400 }), false);
  assert.equal(tapHitsPicture({ ...zoomed, x: -450, y: 400 }), false);
  // Missing dimensions and bad numbers never toggle.
  assert.equal(tapHitsPicture({ ...base, fittedWidth: 0, x: 200, y: 400 }), false);
  assert.equal(tapHitsPicture({ ...base, x: Number.NaN, y: 400 }), false);
});

test('supported kinds are found from bytes, type name and file name', () => {
  assert.equal(detectImageKind({ bytes: bytes([0xff, 0xd8, 0xff, 0xe0]) }).kind, 'jpeg');
  assert.equal(detectImageKind({ bytes: bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) }).kind, 'png');
  assert.equal(detectImageKind({ bytes: bytes([...ascii('GIF89a'), 0, 0]) }).kind, 'gif');
  assert.equal(detectImageKind({ bytes: bytes([...ascii('BM'), 0, 0]) }).kind, 'bmp');
  assert.equal(detectImageKind({ bytes: bytes([...ascii('RIFF'), 0, 0, 0, 0, ...ascii('WEBP')]) }).kind, 'webp');
  const avif = new Uint8Array(32);
  avif.set(ascii('ftypavif'), 4);
  assert.equal(detectImageKind({ bytes: avif }).kind, 'avif');
  assert.equal(detectImageKind({ bytes: bytes(ascii('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"></svg>')) }).kind, 'svg');
  assert.equal(detectImageKind({ mimeType: 'image/webp' }).kind, 'webp');
  assert.equal(detectImageKind({ name: 'photo.JPEG' }).kind, 'jpeg');
  assert.equal(detectImageKind({ mimeType: 'image/tiff', name: 'scan.tif' }).supported, false);
  assert.equal(detectImageKind({ bytes: bytes([0xff, 0xd8, 0xff]) }).supported, true);
  // Bytes win: a non-picture file with a .jpg name is not a JPEG.
  const garbage = detectImageKind({
    bytes: bytes(ascii('this is not a picture')),
    mimeType: 'image/jpeg',
    name: 'photo.jpg',
  });
  assert.equal(garbage.kind, 'unknown');
  assert.equal(garbage.supported, false);
  assert.equal(detectImageKind({ bytes: new Uint8Array(0), mimeType: 'image/jpeg' }).kind, 'jpeg');
  assert.equal(detectImageKind({ bytes: bytes(ascii('GIF89a')) }).animated, true);

  // Animated WebP: VP8X animation flag.
  const webp = new Uint8Array(30);
  webp.set(ascii('RIFF'), 0);
  webp.set(ascii('WEBP'), 8);
  webp.set(ascii('VP8X'), 12);
  webp[20] = 0x02;
  assert.equal(detectImageKind({ bytes: webp }).animated, true);
  webp[20] = 0x00;
  assert.equal(detectImageKind({ bytes: webp }).animated, false);
  assert.equal(detectImageKind({ mimeType: 'image/gif' }).animated, true);
  assert.equal(detectImageKind({ mimeType: 'image/png' }).animated, false);
});

test('SVG is drawn only when nothing in it loads from outside', () => {
  assert.equal(svgIsSelfContained('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>'), true);
  assert.equal(svgIsSelfContained('<svg><defs><linearGradient id="g"/></defs><rect fill="url(#g)"/><use xlink:href="#g"/></svg>'), true);
  assert.equal(svgIsSelfContained('<svg><image href="data:image/png;base64,AAAA"/></svg>'), true);
  assert.equal(svgIsSelfContained('<svg><image href="https://example.com/a.png"/></svg>'), false);
  assert.equal(svgIsSelfContained('<svg><image xlink:href="//example.com/a.png"/></svg>'), false);
  assert.equal(svgIsSelfContained('<svg><rect fill="url(https://example.com/a.svg#x)"/></svg>'), false);
  assert.equal(svgIsSelfContained('<svg><style>@import url(https://example.com/a.css);</style></svg>'), false);
  assert.equal(svgIsSelfContained('<svg><script>fetch("https://example.com")</script></svg>'), false);
  assert.equal(svgIsSelfContained('<svg onload="x()"></svg>'), false);
  assert.equal(svgIsSelfContained('<svg><foreignObject><div/></foreignObject></svg>'), false);
  assert.equal(svgIsSelfContained('<!DOCTYPE svg SYSTEM "http://example.com/a.dtd"><svg/>'), false);
  assert.equal(svgIsSelfContained('<html><body>not svg</body></html>'), false);
  // A relative image path would load from outside too.
  assert.equal(svgIsSelfContained('<svg><image href="photo.png"/></svg>'), false);
});

test('dimensions are read from PNG, GIF, BMP, JPEG, WebP and AVIF headers', () => {
  const png = new Uint8Array(24);
  png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  png.set([0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52], 8);
  png.set([0, 0, 0x01, 0x00, 0, 0, 0x00, 0x80], 16);
  assert.deepEqual(imageDimensions(png), { width: 256, height: 128 });

  const gif = new Uint8Array([...ascii('GIF89a'), 0x40, 0x01, 0xf0, 0x00]);
  assert.deepEqual(imageDimensions(gif), { width: 320, height: 240 });

  const bmp = new Uint8Array(26);
  bmp.set(ascii('BM'), 0);
  bmp.set([0x80, 0x02, 0, 0], 18);
  bmp.set([0x20, 0x01, 0, 0], 22);
  assert.deepEqual(imageDimensions(bmp), { width: 640, height: 288 });

  // JPEG with an APP0 block then a SOF0 block.
  const jpeg = new Uint8Array([
    0xff, 0xd8,
    0xff, 0xe0, 0x00, 0x06, 0x4a, 0x46, 0x49, 0x46,
    0xff, 0xc0, 0x00, 0x0b, 0x08, 0x01, 0x2c, 0x00, 0xc8, 0x01, 0x01, 0x11, 0x00,
    0xff, 0xd9,
  ]);
  assert.deepEqual(imageDimensions(jpeg), { width: 200, height: 300 });

  const webp = new Uint8Array(30);
  webp.set(ascii('RIFF'), 0);
  webp.set(ascii('WEBP'), 8);
  webp.set(ascii('VP8X'), 12);
  webp.set([0x3f, 0x02, 0x00], 24); // 576
  webp.set([0x00, 0x01, 0x00], 27); // 257
  assert.deepEqual(imageDimensions(webp), { width: 576, height: 257 });

  const avif = new Uint8Array(32);
  avif.set(ascii('ftypavif'), 4);
  avif.set(ascii('ispe'), 16);
  avif.set([0, 0, 0x04, 0x00], 24);
  avif.set([0, 0, 0x02, 0xd0], 28);
  assert.deepEqual(imageDimensions(avif), { width: 1024, height: 720 });

  assert.equal(imageDimensions(new Uint8Array([1, 2, 3])), null);
});

test('SVG dimensions come from width/height or viewBox', () => {
  assert.deepEqual(svgDimensions('<svg width="120" height="80"></svg>'), { width: 120, height: 80 });
  assert.deepEqual(svgDimensions('<svg viewBox="0 0 300 200"></svg>'), { width: 300, height: 200 });
  assert.equal(svgDimensions('<svg></svg>'), null);
});

test('the phone held sideways is told apart from lying flat or upright', () => {
  assert.equal(deviceIsLandscape({ x: 9, y: 1 }), true);
  assert.equal(deviceIsLandscape({ x: -8, y: -2 }), true);
  assert.equal(deviceIsLandscape({ x: 1, y: 9 }), false);
  assert.equal(deviceIsLandscape({ x: 0, y: 0 }), false);
  assert.equal(deviceIsLandscape({ x: 2, y: 4 }), false);
});

test('pictures over 40 megapixels are shown smaller', () => {
  assert.equal(MAX_MEGAPIXELS, 40);
  assert.deepEqual(limitDisplaySize(4000, 3000), { width: 4000, height: 3000, scaled: false });
  const big = limitDisplaySize(10000, 8000);
  assert.equal(big.scaled, true);
  assert.ok(big.width * big.height <= 40_000_000);
  assert.ok(Math.abs(big.width / big.height - 10000 / 8000) < 0.01);
  const exact = limitDisplaySize(8000, 5000);
  assert.equal(exact.scaled, false);
});
