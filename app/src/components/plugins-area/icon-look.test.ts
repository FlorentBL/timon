/**
 * One case per way an icon is drawn: the tile and the banner behind it must
 * take the same colours.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { BRAND_COLORS, BRAND_KEYS } from '@/components/brand-mark';
import { coverPaint, isNeutral } from '@/lib/cover-art';
import { CATEGORY_HUES, PLUGIN_CATEGORIES } from '@/lib/plugin-categories';
import { resetSlotsForTests } from '@/lib/plugin-host/slots';
import { itemLook, pluginLook, type LogoLook, type TintedLook } from './icon-look';
import { ItemTile } from './items/pieces';
import { PluginTile } from './pieces';
import { pluginCoverSource, type PluginFace } from './plugin-banner';

// The components are compiled with the classic JSX runtime under the test runner.
(globalThis as { React?: typeof React }).React = React;

const FACE: PluginFace = {
  id: 'quota-monitor', name: 'LLM quota monitor', category: 'monitoring', brand: null,
  iconUrl: 'data:image/svg+xml,%3Csvg%20stroke%3D%22%23000%22%2F%3E', imageUrl: null, coverUrl: null, palette: null,
};

function tile(face: Partial<PluginFace> = {}): string {
  resetSlotsForTests();
  const { id, name, category, brand, iconUrl, imageUrl } = { ...FACE, ...face };
  return renderToStaticMarkup(createElement(PluginTile, { value: { id, name, category, brand, iconUrl, imageUrl, size: 'lg' } }));
}

const banner = (look: LogoLook | TintedLook) => coverPaint({
  seed: 'x', logo: look.drawn === 'logo' ? look.colors : [], hue: look.drawn === 'tinted' ? look.hue : 0,
});

test('a one-ink icon the tile repaints: the banner has the tile’s hue, not the file’s black', () => {
  const { look } = pluginCoverSource(FACE);
  assert.deepEqual(look, { drawn: 'tinted', hue: CATEGORY_HUES.monitoring });
  assert.match(tile(), /timon-plugin-tile[^>]*--tile-h:95/);
  const paint = banner(look as TintedLook);
  assert.equal(paint.source, 'hue');
  assert.match(paint.background, /oklch\([\d.]+ [\d.]+ 95\)/);
  assert.doesNotMatch(paint.background, /#000000/);
});

test('no icon at all: the category’s hue for both', () => {
  for (const category of PLUGIN_CATEGORIES) {
    assert.deepEqual(pluginLook({ category, brand: null }), { drawn: 'tinted', hue: CATEGORY_HUES[category] });
  }
});

test('a provider’s logo keeps its brand’s colours, black and grey included', () => {
  for (const brand of BRAND_KEYS) {
    const look = pluginLook({ category: 'ai', brand }) as LogoLook;
    assert.equal(look.drawn, 'logo', brand);
    assert.equal(look.fill, BRAND_COLORS[brand]![0], brand);
    const html = tile({ brand, category: 'ai', iconUrl: null });
    assert.match(html, new RegExp(`background-color:${look.fill}`, 'i'), brand);
    assert.doesNotMatch(html, /timon-plugin-tile|--tile-h/, brand);
    assert.equal(banner(look).source, 'logo', brand);
  }
  const github = banner(pluginLook({ category: 'ai', brand: 'github' }) as LogoLook);
  for (const hex of github.background.match(/#[0-9a-f]{6}/g)!) assert.ok(isNeutral(hex), hex);
});

test('a catalog picture is read as it is shown, the tile’s drawing standing in when it does not load', () => {
  const imageUrl = '/api/ui/marketplace/plugins/x/icon';
  assert.deepEqual(pluginLook({ category: 'voice', brand: null, imageUrl }), {
    drawn: 'image', url: imageUrl, otherwise: { drawn: 'tinted', hue: CATEGORY_HUES.voice },
  });
  assert.match(tile({ imageUrl }), /<img src="\/api\/ui\/marketplace\/plugins\/x\/icon"/);
});

test('a connector: the colour of its tile first, then what is drawn on it', () => {
  const look = (color: string, fills: Array<string | undefined>) =>
    itemLook({ color, mark: { paths: fills.map((fill) => ({ fill })) } }, 220) as LogoLook;
  assert.deepEqual(look('#24292F', [undefined]).colors, ['#24292F']);
  assert.deepEqual(look('#FFFFFF', ['#F38020']).colors, ['#FFFFFF', '#F38020']);
  // A white tile with its mark in ink is not a white banner.
  assert.deepEqual(look('#FFFFFF', [undefined]).colors, ['#FFFFFF', '#000000']);
  assert.equal(banner(look('#FC6D26', ['#E24329'])).colors[0], '#fc6d26');
  resetSlotsForTests();
  const html = renderToStaticMarkup(createElement(ItemTile, {
    value: { kind: 'connector', id: 'github', name: 'GitHub', logo: { color: '#24292F', monogram: 'G', mark: null }, hue: 220, size: 'lg' },
  }));
  assert.match(html, /background-color:#24292F/);
});

test('a skill, or a server without a logo: the hue of its tile', () => {
  assert.deepEqual(itemLook(null, 285), { drawn: 'tinted', hue: 285 });
});

test('a declared palette still comes first', () => {
  const source = pluginCoverSource({ ...FACE, palette: ['#065f46', '#10b981'] });
  assert.equal(coverPaint({ seed: 'x', palette: source.palette, hue: (source.look as TintedLook).hue }).source, 'palette');
});
