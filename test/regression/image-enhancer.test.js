'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const enhancer = require('../../public/image-enhancer.js');
const indexHtml = fs.readFileSync(path.join(__dirname, '../../public/index.html'), 'utf8');

function rgbaFill(width, height, rgb) {
  const px = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) px.set([...rgb, 255], i * 4);
  return px;
}
function setPx(px, width, x, y, rgb) { px.set([...rgb, 255], (y * width + x) * 4); }
function isBlack(out, width, x, y) { const j = (y * width + x) * 4; return out[j] === 0 && out[j + 1] === 0 && out[j + 2] === 0; }

test('defaults match the qb-image-enhancer app sliders', () => {
  const d = enhancer.DEFAULTS;
  assert.equal(d.blackThreshold, 220);
  assert.equal(d.blueSaturation, 150);
  assert.equal(d.blueValue, 30);
  assert.equal(d.keepBlue, false);
  assert.equal(d.removeSpeckles, true);
  assert.equal(d.scale, 2);
  assert.equal(d.closeKernel, 3);
  assert.equal(d.minComponentArea, 33);
});

test('gray and HSV follow OpenCV 8-bit conversion', () => {
  const { grayOf, hsvOf } = enhancer._internal;
  assert.equal(grayOf(255, 255, 255), 255);
  assert.equal(grayOf(0, 0, 255), 29);
  assert.deepEqual(hsvOf(0, 0, 255), [120, 255, 255]);
  assert.deepEqual(hsvOf(255, 0, 0), [0, 255, 255]);
  assert.deepEqual(hsvOf(128, 128, 128), [0, 0, 128]);
});

test('dark lines become solid black, light paper becomes white, specks are removed', () => {
  const w = 60, h = 40;
  const px = rgbaFill(w, h, [235, 232, 225]);
  for (let x = 5; x < 55; x++) setPx(px, w, x, 20, [70, 70, 70]); // a long grey line
  setPx(px, w, 30, 5, [10, 10, 10]); // a single dark speck
  const out = enhancer.enhancePixels(px, w, h);
  assert.ok(isBlack(out, w, 30, 20), 'line is kept');
  assert.ok(!isBlack(out, w, 30, 5), 'speck is removed');
  assert.ok(!isBlack(out, w, 2, 2), 'paper is white');
});

test('small gaps in a stroke are closed', () => {
  const w = 60, h = 20;
  const px = rgbaFill(w, h, [255, 255, 255]);
  for (let x = 5; x < 55; x++) if (x !== 30) setPx(px, w, x, 10, [0, 0, 0]);
  const out = enhancer.enhancePixels(px, w, h);
  assert.ok(isBlack(out, w, 30, 10), 'one-pixel gap is joined');
});

test('blue strokes are kept (black by default, blue with keepBlue)', () => {
  const w = 60, h = 20;
  const px = rgbaFill(w, h, [255, 255, 255]);
  for (let x = 5; x < 55; x++) setPx(px, w, x, 10, [40, 90, 255]); // saturated blue
  const out = enhancer.enhancePixels(px, w, h);
  assert.ok(isBlack(out, w, 30, 10));
  const blue = enhancer.enhancePixels(px, w, h, { keepBlue: true });
  const j = (10 * w + 30) * 4;
  assert.deepEqual([blue[j], blue[j + 1], blue[j + 2]], [0, 90, 220]);
});

test('non data-URL images are passed through unchanged', async () => {
  assert.equal(await enhancer.enhanceDataUrl('https://res.cloudinary.com/x/image.png'), 'https://res.cloudinary.com/x/image.png');
  assert.equal(await enhancer.enhanceDataUrl(''), '');
});

test('portal loads the enhancer and runs it before every image is stored', () => {
  const scriptAt = indexHtml.indexOf('<script src="image-enhancer.js');
  assert.ok(scriptAt > 0, 'image-enhancer.js is loaded');
  const fnStart = indexHtml.indexOf('async function storeQuestionImage(dataUrl, subject, klass) {');
  assert.ok(fnStart > scriptAt);
  const body = indexHtml.slice(fnStart, fnStart + 200);
  assert.match(body, /^async function storeQuestionImage\(dataUrl, subject, klass\) \{\s*dataUrl = await enhanceQuestionImage\(dataUrl\);/);
  assert.match(indexHtml, /async function enhanceQuestionImage\(dataUrl\)[\s\S]*?catch \(error\)[\s\S]*?return dataUrl;/);
  // All image entry points go through storeQuestionImage.
  const storeCalls = indexHtml.match(/await storeQuestionImage\(/g) || [];
  assert.ok(storeCalls.length >= 3, 'attach/paste/bulk paths call storeQuestionImage');
});
