/**
 * The `examples/plugin-marketplace-card` template, loaded the way the host
 * loads a browser half, with React and `@timon/ui` alone: its compact card
 * takes every catalog card, its block lands on a plugin's page, and the
 * product's card comes back when it leaves.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as React from 'react';
import { createElement, type ComponentType } from 'react';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { register, resetSlotsForTests } from '@/lib/plugin-host/slots';
import { setLocale } from '@/lib/i18n';
import { MarketplaceCardHost } from './marketplace-card';
import { MarketplacePageHost } from './plugin-page';
import { ENTRY, REVOKED, cardValue, pageValue } from './marketplace-fixture';

// The components are compiled with the classic JSX runtime under the test runner.
(globalThis as { React?: typeof React }).React = React;

test('the examples/plugin-marketplace-card template paints the cards and a page block with the SDK alone', async () => {
  resetSlotsForTests();
  setLocale('en');
  const source = readFileSync(resolve(process.cwd(), '..', 'examples', 'plugin-marketplace-card', 'lib', 'client.js'), 'utf8');
  const platform = source
    .replace(/import React from 'react'\n/, 'const React = globalThis.__marketplaceTestReact\n')
    .replace(/import \{([^}]*)\} from '@timon\/ui'\n/, 'const {$1} = globalThis.__marketplaceTestUi\n');
  assert.notEqual(platform, source, 'the client still imports react and @timon/ui');
  const { UI_KIT } = await import('@/lib/plugin-host/ui-kit');
  Object.assign(globalThis, { __marketplaceTestReact: React, __marketplaceTestUi: UI_KIT });
  const dir = mkdtempSync(join(tmpdir(), 'marketplace-example-'));
  try {
    const file = join(dir, 'client.mjs');
    writeFileSync(file, platform);
    const mod = await import(pathToFileURL(file).href) as { apply: (ctx: unknown) => () => void };
    const dispose = mod.apply({ slots: { register: (options: { slot: string }, Component: ComponentType) => register({ ...options, pluginId: 'example-marketplace-card' }, Component) } });
    const available = renderToStaticMarkup(createElement(MarketplaceCardHost, { value: cardValue(ENTRY) }));
    assert.match(available, /data-marketplace-card="acme-notes"/);
    assert.match(available, /data-marketplace-card-action="install"/);
    const revoked = renderToStaticMarkup(createElement(MarketplaceCardHost, { value: cardValue(REVOKED) }));
    assert.match(revoked, /text-destructive/);
    assert.doesNotMatch(revoked, /data-marketplace-card-action/);
    assert.match(renderToStaticMarkup(createElement(MarketplacePageHost, { value: pageValue() })), /data-marketplace-section="at-a-glance"/);
    dispose();
    assert.doesNotMatch(renderToStaticMarkup(createElement(MarketplaceCardHost, { value: cardValue(ENTRY) })), /data-marketplace-card=/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
