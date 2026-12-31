import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PICTURE_MAX_BYTES,
  PICTURE_QUALITY_STEPS,
  base64ByteLength,
  nextPictureQuality,
  resizeForPicture,
} from '../src/lib/picture-size.ts';

test('a large picture is scaled so its longest side is 1600', () => {
  assert.deepEqual(resizeForPicture(4000, 3000), { width: 1600, height: 1200 });
  assert.deepEqual(resizeForPicture(3000, 4000), { width: 1200, height: 1600 });
  assert.equal(resizeForPicture(1600, 1200), null);
  assert.equal(resizeForPicture(1200, 1600), null);
  assert.equal(resizeForPicture(0, 100), null);
});

test('base64 byte length matches the real decoded size', () => {
  assert.equal(base64ByteLength(''), 0);
  assert.equal(base64ByteLength('SGk='), 2);
  assert.equal(base64ByteLength('SGkh'), 3);
  assert.equal(base64ByteLength('/w=='), 1);
  assert.equal(base64ByteLength('AQID\n'), 3);
  assert.equal(PICTURE_MAX_BYTES, 1.5 * 1024 * 1024);
});

test('quality goes down in steps until it fits', () => {
  assert.equal(PICTURE_QUALITY_STEPS.length > 1, true);
  assert.equal(nextPictureQuality(0), PICTURE_QUALITY_STEPS[0]);
  assert.equal(nextPictureQuality(PICTURE_QUALITY_STEPS.length - 1), PICTURE_QUALITY_STEPS[PICTURE_QUALITY_STEPS.length - 1]);
  assert.equal(nextPictureQuality(PICTURE_QUALITY_STEPS.length), null);
  for (let i = 1; i < PICTURE_QUALITY_STEPS.length; i += 1) {
    assert.ok((PICTURE_QUALITY_STEPS[i] ?? 1) < (PICTURE_QUALITY_STEPS[i - 1] ?? 1));
  }
});
