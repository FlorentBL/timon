/**
 * The shared tile draws the catalog's picture first, and gives the tile back
 * to the logo or the category glyph when that picture does not load.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import React, { act, createElement } from 'react';
import { resetSlotsForTests } from '@/lib/plugin-host/slots';
import { PluginTile } from './pieces';
import type { PluginTileValue } from './pieces-context';

// The components are compiled with the classic JSX runtime under the test runner.
(globalThis as { React?: typeof React }).React = React;

const TILE: PluginTileValue = {
  id: 'acme-notes', name: 'Acme Notes', category: 'other', brand: null, iconUrl: null,
  imageUrl: '/api/ui/marketplace/plugins/acme-notes/icon?rev=1', size: 'md',
};

test('a catalog picture that fails leaves the tile it replaced', async () => {
  resetSlotsForTests();
  const dom = new JSDOM('<!doctype html><div id="root"></div>');
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(dom.window.document.getElementById('root') as HTMLElement);
  const host = dom.window.document.getElementById('root') as HTMLElement;
  try {
    await act(async () => { root.render(createElement(PluginTile, { value: TILE })); });
    const image = host.querySelector('img');
    assert.equal(image?.getAttribute('src'), TILE.imageUrl);

    await act(async () => { image?.dispatchEvent(new dom.window.Event('error')); });
    assert.equal(host.querySelector('img'), null);
    assert.ok(host.querySelector('[data-plugin-tile="acme-notes"] svg'), 'the category glyph is back');

    await act(async () => { root.render(createElement(PluginTile, { value: { ...TILE, imageUrl: null } })); });
    assert.equal(host.querySelector('img'), null);
  } finally {
    await act(async () => { root.unmount(); });
  }
});
