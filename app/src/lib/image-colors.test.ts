import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pixelColors } from './image-colors';

/** RGBA pixels: `[colour, how many]`, a `null` colour being transparent. */
const pixels = (...runs: Array<[readonly [number, number, number] | null, number]>): number[] =>
  runs.flatMap(([rgb, count]) => Array.from({ length: count }, () => (rgb ? [...rgb, 255] : [0, 0, 0, 0])).flat());

const BLACK = [0, 0, 0] as const;
const WHITE = [255, 255, 255] as const;
const BLUE = [59, 130, 246] as const;
const ORANGE = [243, 128, 32] as const;

test('the colours that cover the most come first, transparent pixels left out', () => {
  assert.deepEqual(pixelColors(pixels([null, 500], [ORANGE, 30], [BLUE, 70])), ['#3b82f6', '#f38020']);
});

test('a black or grey drawing stays black or grey, as it is shown', () => {
  assert.deepEqual(pixelColors(pixels([null, 90], [BLACK, 10])), ['#000000']);
  assert.deepEqual(pixelColors(pixels([[110, 110, 110], 10])), ['#6e6e6e']);
});

test('white is a colour only when nothing else is drawn', () => {
  assert.deepEqual(pixelColors(pixels([WHITE, 900], [BLUE, 20])), ['#3b82f6']);
  assert.deepEqual(pixelColors(pixels([WHITE, 10])), ['#ffffff']);
  assert.deepEqual(pixelColors(pixels([null, 10])), []);
});

test('the soft edge of a shape is not a colour of its own', () => {
  assert.deepEqual(pixelColors(pixels([BLUE, 960], [[157, 193, 251], 20], [[66, 136, 246], 20])), ['#3b82f6']);
});
