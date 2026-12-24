/**
 * The `examples/plugin-gallery-pieces` template, loaded the way the host loads
 * it: its imports are the platform modules, so it paints the four pieces with
 * the SDK alone, and leaves them to the product when disposed.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import React, { createElement, type ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { setLocale } from '@/lib/i18n';
import { register, resetSlotsForTests } from '@/lib/plugin-host/slots';
import { PluginBento } from './bento';
import type { PluginBentoCard } from './bento-context';
import { PluginCover } from './cover';
import { PluginTypes, PluginWorlds } from './head';
import type { ItemTileValue } from './items/context';
import { ItemPage, ItemRow, ItemTile } from './items/pieces';
import { PluginEmptyState, PluginInstallButton, PluginRow, PluginTile } from './pieces';
import type { PluginRowValue } from './pieces-context';
import { HolderList } from '../skills/holder-list';
import { SkillRecipients } from '../skills/skill-recipients';

// The components are compiled with the classic JSX runtime under the test runner.
(globalThis as { React?: typeof React }).React = React;

const ROW: PluginRowValue = {
  plugin: {
    id: 'acme-notes', name: 'Acme Notes', description: null, category: 'other', publisher: 'acme',
    trust: null, state: 'available', version: '1.0.0', update: null, refusal: null, revoked: false, installs: null,
  },
  tile: null,
  meta: ['acme'],
  dense: false,
  href: '/plugins/catalog/acme-notes',
  open: () => {},
  action: null,
};

const ITEM_TILE: ItemTileValue = { kind: 'skill', id: 'release-notes', name: 'Release notes', logo: null, hue: 200, size: 'md' };

const BENTO_CARD: PluginBentoCard = {
  id: 'connectors', kind: 'connectors', title: 'Connect your tools', text: null, tone: 'white', hue: 60,
  href: '/plugins/connectors', linkLabel: null, status: null, note: null, action: null, art: null,
  columns: 12, mediumColumns: 12, rows: 1,
};

test('the examples/plugin-gallery-pieces template paints the pieces with the SDK alone', async () => {
  resetSlotsForTests();
  setLocale('en');
  const source = readFileSync(resolve(process.cwd(), '..', 'examples', 'plugin-gallery-pieces', 'lib', 'client.js'), 'utf8');
  const platform = source
    .replace(/import React from 'react'\n/, 'const React = globalThis.__piecesTestReact\n')
    .replace(/import \{([^}]*)\} from '@timon\/ui'\n/, 'const {$1} = globalThis.__piecesTestUi\n');
  assert.notEqual(platform, source, 'the client still imports react and @timon/ui');
  const { UI_KIT } = await import('@/lib/plugin-host/ui-kit');
  Object.assign(globalThis, { __piecesTestReact: React, __piecesTestUi: UI_KIT });
  const dir = mkdtempSync(join(tmpdir(), 'pieces-example-'));
  const tile = () => renderToStaticMarkup(createElement(PluginTile, {
    value: { id: 'acme-notes', name: 'Acme Notes', category: 'other', brand: null, iconUrl: null, imageUrl: null, size: 'md' },
  }));
  const button = () => renderToStaticMarkup(createElement(PluginInstallButton, {
    value: { id: 'acme-notes', name: 'Acme Notes', step: 'install', run: () => {}, size: 'md' },
  }));
  try {
    const file = join(dir, 'client.mjs');
    writeFileSync(file, platform);
    const mod = await import(pathToFileURL(file).href) as { apply: (ctx: unknown) => () => void };
    const dispose = mod.apply({ slots: { register: (options: { slot: string }, Component: ComponentType) => register({ ...options, pluginId: 'example-gallery-pieces' }, Component) } });
    assert.match(tile(), /data-square-tile="acme-notes"/);
    assert.match(renderToStaticMarkup(createElement(PluginRow, { value: ROW })), /data-card-row="acme-notes"/);
    assert.match(button(), /data-get="install"/);
    assert.match(renderToStaticMarkup(createElement(PluginEmptyState, { title: 'Nothing' })), /data-quiet-empty/);
    const bento = () => renderToStaticMarkup(createElement(PluginBento, { value: { cards: [BENTO_CARD] } }));
    assert.match(bento(), /data-plain-bento[\s\S]*href="\/plugins\/connectors"/);
    const head = () => renderToStaticMarkup(createElement('div', null,
      createElement(PluginWorlds, { value: { worlds: [{ id: 'skills', name: 'Skills', text: '', count: 4, href: '/plugins/skills', current: true }] } }),
      createElement(PluginTypes, { value: { types: [{ id: 'mcp', label: 'MCP connectors', count: 2, href: '/plugins/connectors', current: false }] } })));
    assert.match(head(), /data-plain-worlds[\s\S]*Skills \(4\)[\s\S]*data-plain-types[\s\S]*MCP connectors \(2\)/);
    const itemTile = () => renderToStaticMarkup(createElement(ItemTile, { value: ITEM_TILE }));
    const item = { kind: 'skill' as const, id: 'release-notes', name: 'Release notes', description: null, author: null, state: 'ready' as const, note: null, usedBy: [] };
    assert.match(itemTile(), /data-square-item="release-notes"/);
    assert.match(renderToStaticMarkup(createElement(ItemRow, {
      value: { item, tile: null, meta: [], href: '/plugins/skills/item/release-notes', open: () => {}, action: null },
    })), /data-card-item="release-notes"/);
    assert.match(renderToStaticMarkup(createElement(ItemPage, {
      value: { item, cover: null, tile: null, back: { label: 'Skills', run: () => {} }, action: null, tabs: [], tab: '', selectTab: () => {}, body: null, aside: null },
    })), /data-plain-item="release-notes"/);
    const cover = () => renderToStaticMarkup(createElement(PluginCover, {
      source: { kind: 'plugin', id: 'acme-notes', name: 'Acme Notes', imageUrl: null, palette: ['#24292F', '#f38020'], look: { drawn: 'tinted', hue: 200 }, mark: null },
    }));
    assert.match(cover(), /data-flat-cover="acme-notes"[^>]*style="background:radial-gradient/);
    const holders = () => renderToStaticMarkup(createElement(HolderList, {
      skill: { id: 'release-notes', tools: ['WebFetch'] },
      access: {
        status: 'ready',
        agents: [{ name: 'zeus', label: 'Zeus', project: null, role: null, allowedTools: [] }],
        bySkill: new Map(),
        grants: { manage: true, privileged: true },
        reload: async () => {},
      },
      toolsOfSkill: new Map(),
      checked: () => false,
      control: (_holding, id) => createElement('input', { id, type: 'checkbox' }),
    }));
    // The control the host drew stands in the replacement, tied to the agent's name.
    assert.match(holders(), /data-plain-holders="release-notes"[\s\S]*id="skill-holder-zeus"[\s\S]*for="skill-holder-zeus"[\s\S]*Would add: WebFetch/);
    const recipients = () => renderToStaticMarkup(createElement(SkillRecipients, { skill: 'release-notes', defaultOpen: true }));
    // Before the rights are read, nothing can be written.
    assert.match(recipients(), /data-plain-recipients="release-notes"[\s\S]*disabled=""[^>]*>Attach/);
    dispose();
    assert.doesNotMatch(holders(), /data-plain-holders/);
    assert.match(holders(), /data-holder="zeus"/);
    assert.doesNotMatch(recipients(), /data-plain-recipients/);
    assert.match(recipients(), /aria-label="Who receives this skill"/);
    assert.doesNotMatch(tile(), /data-square-tile/);
    assert.match(cover(), /data-plugin-cover="acme-notes"/);
    assert.match(button(), /data-plugin-install="install"/);
    assert.match(bento(), /data-bento="connectors"/);
    assert.doesNotMatch(head(), /data-plain-(worlds|types)/);
    assert.match(head(), /data-world="skills"[\s\S]*data-type="mcp"/);
    // Disposed, the common card leaves its slots to the product again.
    assert.doesNotMatch(itemTile(), /data-square-item/);
    assert.match(itemTile(), /data-item-tile="release-notes"/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
