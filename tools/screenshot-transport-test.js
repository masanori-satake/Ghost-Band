// Node unit tests for screenshot-transport.js: the width a captured
// frame is shrunk to before it enters the data channel.
// Run: node tools/screenshot-transport-test.js
'use strict';
const assert = require('assert');
const { transportWidth } = require('../screenshot-transport.js');

let passed = 0;
function check(name, actual, expected) {
  assert.strictEqual(actual, expected, name);
  passed++;
  console.log('ok -', name);
}

// Small window: 1280 CSS px at host DPR 1.25 -> 1600px bitmap.
// Sent as captured (no shrink, no re-encode), as before.
check('small window keeps bitmap',
  transportWidth(1600, { captureCssWidth: 1280, devicePixelRatio: 1.25 }),
  1600);

// Fullscreen on the same display: 1536 CSS px, 1920px bitmap.
// The old fixed 1600px cap blurred this; now it goes as captured.
check('fullscreen 1536 CSS keeps 1920px bitmap',
  transportWidth(1920, { captureCssWidth: 1536, devicePixelRatio: 1.25 }),
  1920);

// Fullscreen 1920 CSS px at DPR 1: bitmap already matches the
// participant's device pixels at DPR 1.25 or below.
check('fullscreen 1920 CSS at DPR 1 keeps bitmap',
  transportWidth(1920, { captureCssWidth: 1920, devicePixelRatio: 1 }),
  1920);

// Fullscreen 1920 CSS px at host DPR 1.5: 2880px bitmap shrinks to
// CSS width * assumed participant DPR 1.25, not to 1600.
check('high-DPR fullscreen shrinks to CSS*1.25',
  transportWidth(2880, { captureCssWidth: 1920, devicePixelRatio: 1.5 }),
  2400);

// 2560 CSS px fullscreen at DPR 1 goes as captured.
check('2560 CSS fullscreen keeps bitmap',
  transportWidth(2560, { captureCssWidth: 2560, devicePixelRatio: 1 }),
  2560);

// 4K share is bounded by the 2560px ceiling.
check('4K share bounded at 2560',
  transportWidth(3840, { captureCssWidth: 3840, devicePixelRatio: 1 }),
  2560);
check('4K CSS at DPR 2 bounded at 2560',
  transportWidth(7680, { captureCssWidth: 3840, devicePixelRatio: 2 }),
  2560);

// Tiny window never upscales: target is the bitmap itself even
// though the floor is 1600.
check('tiny window never upscales',
  transportWidth(800, { captureCssWidth: 640, devicePixelRatio: 1.25 }),
  800);

// Missing viewport falls back to bitmap/DPR, then to the floor.
check('no viewport, DPR unknown',
  transportWidth(1920, null), 1920);
check('viewport without CSS width uses DPR',
  transportWidth(1920, { devicePixelRatio: 1.25 }), 1920);
check('no viewport, huge bitmap bounded',
  transportWidth(3840, null), 2560);

console.log(passed + ' passed');
