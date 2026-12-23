import { test } from 'node:test';
import assert from 'node:assert/strict';
import { coverPaint, isNeutral, logoColors, readPalette, svgColors } from './cover-art';

const hexes = (background: string): string[] => background.match(/#[0-9a-f]{6}/g) ?? [];

test('the declared palette wins over the logo, the logo over the hue', () => {
  const all = { seed: 'acme', hue: 200, palette: ['#112233', '#445566'], logo: ['#f38020'] };
  assert.equal(coverPaint(all).source, 'palette');
  assert.equal(coverPaint({ ...all, palette: undefined }).source, 'logo');
  assert.equal(coverPaint({ ...all, palette: undefined, logo: [] }).source, 'hue');
});

test('an invalid palette is ignored whole, and nothing of it reaches the style', () => {
  for (const palette of [
    ['#112233'],
    ['#111111', '#222222', '#333333', '#444444', '#555555'],
    ['#112233', 'red'],
    ['#112233', '#abc'],
    ['#112233', '#000000); background-image: url(https://evil.test/x'],
    ['#112233', 7],
    '#112233',
    null,
  ]) {
    assert.deepEqual(readPalette(palette), [], JSON.stringify(palette));
    const paint = coverPaint({ seed: 'acme', hue: 200, palette, logo: ['url(https://evil.test)'] });
    assert.equal(paint.source, 'hue');
    assert.doesNotMatch(paint.background, /url|evil|red\b/);
  }
  assert.deepEqual(readPalette(['#AABBCC', '#001122']), ['#aabbcc', '#001122']);
});

test('the same page always has the same banner, and another name another one', () => {
  const input = { seed: 'cloudflare', hue: 0, logo: ['#f38020'] };
  assert.deepEqual(coverPaint(input), coverPaint({ ...input }));
  assert.notEqual(coverPaint(input).background, coverPaint({ ...input, seed: 'gitlab' }).background);
  // The name moves the halos, never the colours.
  assert.deepEqual(new Set(hexes(coverPaint(input).background)), new Set(hexes(coverPaint({ ...input, seed: 'x' }).background)));
});

test('a black, white or grey logo gives black and grey, never an invented hue', () => {
  for (const logo of [['#000000'], ['#ffffff'], ['#24292f'], ['#ffffff', '#000000'], ['#999999']]) {
    const paint = coverPaint({ seed: 'brand', hue: 120, logo });
    assert.equal(paint.source, 'logo');
    assert.doesNotMatch(paint.background, /oklch|hsl/);
    for (const hex of hexes(paint.background)) assert.ok(isNeutral(hex), `${logo.join()} → ${hex}`);
    assert.equal(paint.ink, '#ffffff', 'dark enough for a white mark');
  }
});

test('white is left out of a logo only when something else remains', () => {
  assert.deepEqual(logoColors(['#FFFFFF', '#F38020']), ['#f38020']);
  assert.deepEqual(logoColors(['#ffffff']), ['#ffffff']);
  assert.deepEqual(logoColors(['#111111', '#111111', 'nope', '#222222', '#333333', '#444444', '#555555']), ['#111111', '#222222', '#333333', '#444444']);
});

test('a light ground takes a dark mark', () => {
  assert.equal(coverPaint({ seed: 'hf', hue: 0, logo: ['#ffd21e'] }).ink, '#000000');
  assert.equal(coverPaint({ seed: 'p', hue: 0, palette: ['#ffffff', '#f38020'] }).ink, '#000000');
});

test('without colours the hue of the category is kept close', () => {
  for (const seed of ['a', 'mail', 'growth-studio', 'zzz']) {
    const hues = [...coverPaint({ seed, hue: 250 }).background.matchAll(/oklch\([\d.]+ [\d.]+ (\d+)\)/g)].map((m) => Number(m[1]));
    assert.ok(hues.length > 0);
    for (const hue of hues) assert.ok(Math.abs(hue - 250) <= 40, `${seed}: ${hue}`);
  }
});

test('the colours of an SVG are read from attributes and styles', () => {
  const svg = `<svg><rect fill="#F59E0B"/><path stroke='#fff' style="fill: #1234; stroke:none"/>
    <stop stop-color="#00000000"/><stop stop-color="#336699cc"/><g fill="currentColor" color="black"/><path fill="url(#a)" data-x="#zzz"/></svg>`;
  assert.deepEqual(svgColors(svg), ['#f59e0b', '#ffffff', '#112233', '#336699', '#000000']);
  assert.deepEqual(svgColors('<svg fill="none" stroke="currentColor"/>'), []);
});
