/**
 * The Timon theme, a built-in plugin package (`plugins/theme-timon`): the
 * default theme of an account without a row, worn only by the account that
 * has it as its theme, the 2026 palette in dark and light, and a floor copy
 * of its tokens that must stay equal to the package's.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DEFAULT_CHROME_PREFS, isClientPluginWanted, type PublicPlugin } from './plugin-host/loader';
import { ThemeFloor } from './plugin-host/theme-floor';
import { DEFAULT_USER_PREFS } from './auth';
import { TIMON_THEME_GLOW_CSS, TIMON_THEME_PLUGIN, TIMON_THEME_TOKENS_CSS } from '@/plugins-client/theme-timon-floor';

Object.defineProperty(globalThis, 'React', { value: React, configurable: true, writable: true });

/** The floor takes an optional props object: typed here so `createElement` keeps the `theme` prop. */
const Floor = ThemeFloor as (props: { theme?: string }) => React.ReactElement;

const repo = resolve(process.cwd(), '..');
const pkgDir = join(repo, 'plugins', 'theme-timon');
const clientSource = readFileSync(join(pkgDir, 'lib', 'client.js'), 'utf8');
const template = (name: string) => new RegExp(`const ${name} = \`([\\s\\S]*?)\``).exec(clientSource)?.[1] ?? '';

test('the Timon theme is the default an account without a row gets', () => {
  assert.equal(DEFAULT_USER_PREFS.theme, TIMON_THEME_PLUGIN);
  assert.equal(DEFAULT_CHROME_PREFS.theme, TIMON_THEME_PLUGIN);
});

test('a built-in package: listed, a theme manifest, named Timon', () => {
  const list = JSON.parse(readFileSync(join(repo, 'orchestrator', 'builtin-plugins.json'), 'utf8')) as { plugins: { pkg: string; source: string; enabledByDefault?: boolean }[] };
  const entry = list.plugins.find((p) => p.source === '../plugins/theme-timon');
  assert.ok(entry && entry.enabledByDefault !== false, 'shipped and on');
  const manifest = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8')) as { name: string; timon: { id: string; kind: string; label: string; client: { slots: string[] } } };
  assert.equal(manifest.name, entry.pkg);
  assert.equal(manifest.timon.id, TIMON_THEME_PLUGIN);
  assert.equal(manifest.timon.kind, 'theme');
  assert.equal(manifest.timon.label, 'Timon');
  assert.deepEqual(manifest.timon.client.slots, ['theme']);
});

test('installed is not worn: the loader mounts it only for the account that chose it', () => {
  const plugin = { id: TIMON_THEME_PLUGIN, state: 'active', kind: ['theme'], client: { rev: '1', slots: ['theme'] } } as unknown as PublicPlugin;
  assert.equal(isClientPluginWanted(plugin, { theme: TIMON_THEME_PLUGIN, layout: '@timon/ui-layout' }), true);
  assert.equal(isClientPluginWanted(plugin, { theme: '@timon/ui-theme', layout: '@timon/ui-layout' }), false);
});

test('the package registers its palette and its glows in the theme slot', async (t) => {
  const platform = clientSource.replace(/import React from 'react'\n/, 'const React = globalThis.__timonThemeReact\n');
  assert.notEqual(platform, clientSource, 'the client imports react');
  Object.assign(globalThis, { __timonThemeReact: React });
  const dir = mkdtempSync(join(tmpdir(), 'theme-timon-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'client.mjs'), platform);
  const mod = await import(pathToFileURL(join(dir, 'client.mjs')).href) as { apply: (ctx: unknown) => unknown };
  let slot = '';
  let Component: React.ComponentType | null = null;
  mod.apply({ slots: { register: (options: { slot: string }, C: React.ComponentType) => { slot = options.slot; Component = C; return () => undefined; } } });
  assert.equal(slot, 'theme');
  const html = renderToStaticMarkup(React.createElement(Component!));
  assert.ok(html.includes('id="timon-theme-timon"') && html.includes('--surface-0: 266 15% 10.5%') && html.includes('radial-gradient'));
});

test('the floor copy is the package\'s tokens, word for word', () => {
  const tokens = template('TOKENS');
  assert.ok(tokens.includes('--primary'), 'TOKENS read from the package');
  assert.equal(TIMON_THEME_TOKENS_CSS, tokens, 'app/src/plugins-client/theme-timon-floor.ts must copy plugins/theme-timon/lib/client.js');
});

test('the palette: the website\'s violet-black in dark, beige in light, peach and copper', () => {
  const [dark, light] = template('TOKENS').split(':root.light');
  assert.ok(dark && light);
  assert.match(dark, /--surface-0: 266 15% 10\.5%;/);
  // The frame, the islands and the cards read apart: steps of at least 2.5 points, the frame well below.
  const lightness = (name: string) => Number(new RegExp(`--${name}: \\d+ \\d+% ([\\d.]+)%`).exec(dark)?.[1]);
  assert.ok(lightness('surface-0') - lightness('chrome') >= 5, 'islands stand off the frame');
  assert.ok(lightness('surface-1') - lightness('surface-0') >= 2.5, 'cards stand off the islands');
  assert.ok(lightness('border') > lightness('surface-4'), 'borders above the highest surface');
  assert.match(dark, /--primary: 24 90% 77\.3%;/);
  assert.match(dark, /--foreground: 30 50% 93\.7%;/);
  assert.match(light, /--surface-0: 33 32% 93\.2%;/);
  assert.match(light, /--primary: 21 48% 44%;/);
  const surfaces = [...dark.matchAll(/--surface-\d: (\d+) (\d+)%/g)].map((m) => ({ h: Number(m[1]), s: Number(m[2]) }));
  assert.ok(surfaces.length >= 5);
  for (const { h, s } of surfaces) assert.ok(h >= 260 && h <= 280 && s >= 10, `violet-black like the site: ${h} ${s}%`);
});

test('light: a beige page and frame, white cards, menus, dialogs, fields and panels, a beige hover', () => {
  const [dark, light] = template('TOKENS').split(':root.light');
  assert.ok(dark && light);
  const triple = (name: string): string => new RegExp(`--${name}: ([\\d.]+ [\\d.]+% [\\d.]+%);`).exec(light)?.[1] ?? '';
  const beige = (name: string) => {
    const [h, s, l] = (triple(name).match(/[\d.]+/g) ?? []).map(Number) as [number, number, number];
    assert.ok(h >= 25 && h <= 40 && s >= 20 && l < 95, `--${name} beige, not neutral nor white: ${triple(name)}`);
  };
  for (const name of ['surface-0', 'surface-2', 'surface-4', 'surface-sunken', 'chrome']) beige(name);
  // Cards (surface-1), menus and dialogs (surface-3), then fields and panels.
  for (const name of ['surface-1', 'surface-3', 'field', 'panel']) assert.equal(triple(name), '0 0% 100%', `--${name} is white`);
  assert.match(light, /--card: var\(--surface-1\);/);
  assert.match(light, /--popover: var\(--surface-3\);/);
  assert.match(light, /--muted: var\(--surface-2\);/, 'the hover of a white row is the beige step');
  assert.match(light, /--sheet: var\(--surface-0\);/, 'a window that holds panels is painted like the page');
  // Unset in dark: the components keep the tint they had there.
  assert.doesNotMatch(dark, /--(field|panel|sheet)(-alpha)?:/);

  // WCAG contrast, on the two surfaces text and fields sit on.
  const luminance = (hsl: string): number => {
    const [h, s, l] = (hsl.match(/[\d.]+/g) ?? []).map(Number) as [number, number, number];
    const light01 = l / 100;
    const a = (s / 100) * Math.min(light01, 1 - light01);
    const channel = (n: number) => {
      const k = (n + h / 30) % 12;
      const c = light01 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(0) + 0.7152 * channel(8) + 0.0722 * channel(4);
  };
  const contrast = (a: string, b: string) => {
    const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
    return (high + 0.05) / (low + 0.05);
  };
  for (const surface of ['surface-0', 'surface-1', 'surface-2']) {
    for (const text of ['foreground', 'muted-foreground']) assert.ok(contrast(triple(text), triple(surface)) >= 4.5, `${text} on ${surface}`);
  }
  assert.ok(contrast(triple('primary'), triple('surface-1')) >= 4.5, 'accent text on a card');
  assert.ok(contrast(triple('primary'), triple('primary-foreground')) >= 4.5, 'the label of a primary button');
  // A white field on a white card is told by its outline alone.
  assert.ok(contrast(triple('input'), triple('surface-1')) >= 1.9, 'field outline on a card');
});

test('without the tokens, a tintable surface paints exactly the tint it replaces', async () => {
  const { default: postcss } = await import('postcss');
  const { default: tailwind } = await import('tailwindcss');
  const { default: config } = await import('../../tailwind.config');
  const raw = '<div class="bg-panel/40 bg-panel-card/55 bg-field bg-field-page bg-field-ink/[0.06] bg-sheet"></div>';
  const { css } = await postcss([tailwind({ ...config, content: [{ raw, extension: 'html' }] })]).process('@tailwind utilities;', { from: undefined });
  const painted = (selector: string): string => new RegExp(`${selector.replace(/[\\/[\]().]/g, '\\$&')} \\{[^}]*?background-color: ([^;\\n]+)`).exec(css)?.[1] ?? '';
  assert.equal(painted('.bg-panel\\/40'), 'hsl(var(--panel, var(--muted)) / var(--panel-alpha, 0.4))');
  assert.equal(painted('.bg-panel-card\\/55'), 'hsl(var(--panel, var(--card)) / var(--panel-alpha, 0.55))');
  assert.equal(painted('.bg-field'), 'hsl(var(--field, var(--muted)) / var(--field-alpha, var(--tw-bg-opacity, 1)))');
  assert.equal(painted('.bg-field-page'), 'hsl(var(--field, var(--background)) / var(--field-alpha, var(--tw-bg-opacity, 1)))');
  assert.equal(painted('.bg-field-ink\\/\\[0\\.06\\]'), 'hsl(var(--field, var(--foreground)) / var(--field-alpha, 0.06))');
  assert.equal(painted('.bg-sheet'), 'hsl(var(--sheet, var(--card)) / var(--sheet-alpha, var(--tw-bg-opacity, 1)))');
  // The product palette sets none of them: its own light and dark keep their tints.
  const { THEME_TOKENS_CSS } = await import('@/plugins-client/ui-theme-tokens');
  assert.doesNotMatch(THEME_TOKENS_CSS, /--(field|panel|sheet)(-alpha)?:/);
});

test('the glows stay very light, and their floor copy is the package\'s, word for word', () => {
  const alphas = [...template('GLOW').matchAll(/\/ (0\.\d+)\)/g)].map((m) => Number(m[1]));
  assert.ok(alphas.length >= 4);
  for (const a of alphas) assert.ok(a <= 0.08, `glow ${a}`);
  assert.ok(!TIMON_THEME_TOKENS_CSS.includes('radial-gradient'), 'the tokens stay tokens');
  // A copy that drifts would make the plugin's arrival change the body's
  // background again, and with it restyle the whole page.
  assert.equal(TIMON_THEME_GLOW_CSS, template('GLOW'), 'app/src/plugins-client/theme-timon-floor.ts must copy plugins/theme-timon/lib/client.js');
});

test('the floor paints Timon\'s tokens before hydration for an account that wears it, after the product\'s', () => {
  const worn = renderToStaticMarkup(React.createElement(Floor, { theme: TIMON_THEME_PLUGIN }));
  assert.equal(worn.split('@layer timon-floor').length - 1, 2, 'the product\'s part and Timon\'s, both in the floor\'s layer');
  assert.ok(worn.lastIndexOf('--surface-0: 266 15% 10.5%') > worn.indexOf('--surface-0: 220 12% 11%'), 'after the product\'s, so it wins in the layer');
  const product = renderToStaticMarkup(React.createElement(Floor, { theme: '@timon/ui-theme' }));
  assert.ok(!product.includes('266 15% 10.5%'), 'an account on the product theme gets the product floor only');
  assert.ok(worn.includes('radial-gradient'), 'the account that wears Timon gets its glows from the first paint');
  assert.ok(!product.includes('radial-gradient'), 'an account on the product theme gets no Timon glow');
});

test('the floor follows a theme chosen without a reload: leaving Timon takes its glows off, coming back brings them back', async (t) => {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/' });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event']) {
    install(key, key === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[key]);
  }
  install('IS_REACT_ACT_ENVIRONMENT', true);
  let theme = '@timon/ui-theme';
  install('fetch', async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/api/ui/plugins')) return Response.json({ plugins: [] });
    if (url.includes('/api/ui/auth/me')) return Response.json({ prefs: { theme, layout: '@timon/ui-layout', scheme: 'dark' } });
    return new Response('not found', { status: 404 });
  });
  const { createRoot } = await import('react-dom/client');
  const { resetClientPluginsForTests, syncClientPlugins } = await import('./plugin-host/loader');
  resetClientPluginsForTests();
  const root = createRoot(dom.window.document.getElementById('root')!);
  t.after(async () => {
    await React.act(async () => { root.unmount(); });
    resetClientPluginsForTests();
    dom.window.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  const floor = () => dom.window.document.getElementById('root')!.innerHTML;

  // The server read Timon for the first paint.
  await React.act(async () => { root.render(React.createElement(Floor, { theme: TIMON_THEME_PLUGIN })); });
  assert.ok(floor().includes('radial-gradient'), 'the glows from the first paint');

  // The person picks the product theme in Settings > Appearance, which syncs the plugins.
  await React.act(async () => { await syncClientPlugins(); });
  assert.ok(!floor().includes('radial-gradient'), 'no Timon glow once the active theme is not Timon');
  assert.ok(!floor().includes('266 15% 10.5%'), 'nor Timon\'s tokens');
  assert.ok(floor().includes('--surface-0: 220 12% 11%'), 'the product floor stays');

  theme = TIMON_THEME_PLUGIN;
  await React.act(async () => { await syncClientPlugins(); });
  assert.ok(floor().includes('radial-gradient'), 'back on Timon, the glows are back');
});
