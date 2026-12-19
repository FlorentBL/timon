import assert from 'node:assert/strict';
import { waitUntil } from './test-wait';
import test from 'node:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { UI_KIT } from './plugin-host/ui-kit';
import { setLocale } from './i18n';
import { announceAccount } from './account-change';

/**
 * The shipped quota monitor (`examples/plugin-quota-monitor`), loaded as the
 * platform loads it: plain ESM whose `react` and `@timon/ui` imports are the
 * platform's own. What this pins: ONE widget registration, admitted on the top
 * bar's line and placed there by default, taking over the keyless tile's place,
 * and painting the ring flat or the tile in a column.
 */
type Registration = { options: { slot: string; key?: string; widget?: Record<string, unknown> }; Component: (props: Record<string, unknown>) => React.ReactNode };

async function loadClient(): Promise<{ apply: (ctx: unknown) => () => void; cleanup: () => void }> {
  const source = readFileSync(resolve(process.cwd(), '..', 'examples', 'plugin-quota-monitor', 'lib', 'client.js'), 'utf8');
  const platform = source
    .replace(/import React from 'react'\n/, 'const React = globalThis.__quotaTestReact\n')
    .replace(/import \{([^}]*)\} from '@timon\/ui'\n/, 'const {$1} = globalThis.__quotaTestUi\n')
    .replace(/import \* as platform from '@timon\/ui'\n/, 'const platform = globalThis.__quotaTestUi\n');
  assert.notEqual(platform, source, 'the client still imports react and @timon/ui');
  assert.ok(!/from '(react|@timon\/ui)'/.test(platform), 'every platform import rewritten');
  Object.assign(globalThis, { React, __quotaTestReact: React, __quotaTestUi: UI_KIT });
  const dir = mkdtempSync(join(tmpdir(), 'quota-monitor-'));
  const file = join(dir, 'client.mjs');
  writeFileSync(file, platform);
  const mod = await import(pathToFileURL(file).href) as { apply: (ctx: unknown) => () => void };
  return { apply: mod.apply, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test('the quota monitor is one widget: ring on the top bar, tile in a rail', async () => {
  setLocale('en');
  const manifest = JSON.parse(readFileSync(resolve(process.cwd(), '..', 'examples', 'plugin-quota-monitor', 'package.json'), 'utf8')) as {
    timon: { settings: Array<{ key: string }> };
  };
  assert.deepEqual(manifest.timon.settings.map(({ key }) => key), ['warningAt', 'criticalAt', 'hiddenBackends', 'historyDays']);
  const { apply, cleanup } = await loadClient();
  try {
    const registrations: Registration[] = [];
    const ctx = {
      id: 'quota-monitor',
      slots: { register: (options: Registration['options'], Component: Registration['Component']) => { registrations.push({ options, Component }); return () => {}; } },
      api: async () => Response.json({ entries: [] }),
      settings: { set: async () => new Response(null) },
    };
    apply(ctx);

    // No `topbar.item` any more: the ring IS the widget's flat form.
    assert.deepEqual(registrations.map((r) => r.options.slot).sort(), ['cockpit.widget', 'settings.section']);
    const widget = registrations.find((r) => r.options.slot === 'cockpit.widget')!;
    assert.equal(widget.options.key, 'quota');
    assert.deepEqual(
      { zone: widget.options.widget?.zone, bar: widget.options.widget?.bar, placed: widget.options.widget?.placedByDefault, former: widget.options.widget?.formerKeys },
      { zone: 'topbar.widget', bar: true, placed: true, former: [''] },
    );

    const grip = React.createElement('button', { type: 'button' }, 'grip');
    const flat = renderToStaticMarkup(React.createElement(widget.Component, { orientation: 'horizontal', handle: grip }));
    assert.match(flat, /aria-label="Open LLM quotas"/, 'the ring and its menu');
    assert.match(flat, /data-quota-rings="horizontal"/, 'rings share the top-bar line');
    assert.doesNotMatch(flat, /<section/, 'no tile on the line');
    assert.match(flat, /grip/);

    // A sidebar: the same rings, stacked, without the tile.
    const stacked = renderToStaticMarkup(React.createElement(widget.Component, { orientation: 'vertical', compact: true, handle: grip }));
    assert.match(stacked, /data-quota-rings="vertical"/);
    assert.match(stacked, /aria-label="Open LLM quotas"/);
    assert.doesNotMatch(stacked, /<section/, 'no tile in a sidebar');
    assert.match(stacked, /grip/);

    const tile = renderToStaticMarkup(React.createElement(widget.Component, { orientation: 'vertical', handle: grip }));
    assert.match(tile, /<section/);
    assert.match(tile, /LLM quotas/);
    assert.match(tile, /Usage over the last seven days/, 'the empty seven-day chart remains visible');
    assert.doesNotMatch(tile, /Open LLM quotas/, 'a wide zone gets the tile, not the rings');
    assert.doesNotMatch(tile, /data-quota-rings=/);
  } finally {
    cleanup();
  }
});

test('warning and critical threshold controls remain configurable', async () => {
  setLocale('en');
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  install('self', dom.window);
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'KeyboardEvent', 'getComputedStyle']) {
    install(key, key === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[key]);
  }
  install('IS_REACT_ACT_ENVIRONMENT', true);
  const { apply, cleanup } = await loadClient();
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(dom.window.document.getElementById('root')!);
  const registrations: Registration[] = [];
  const changes: Array<[string, number]> = [];
  let dispose = () => {};
  try {
    dispose = apply({
      id: 'quota-monitor',
      slots: { register: (options: Registration['options'], Component: Registration['Component']) => { registrations.push({ options, Component }); return () => {}; } },
      api: async () => Response.json({
        providers: [],
        settings: { hiddenBackends: [], warningAt: 72, criticalAt: 91 },
      }),
      settings: { set: async (key: string, value: number) => { changes.push([key, value]); return new Response(null); } },
    });
    const settings = registrations.find((registration) => registration.options.slot === 'settings.section')!;
    await React.act(async () => { root.render(React.createElement(settings.Component, {})); });
    await waitUntil(React.act, () => document.querySelectorAll('input[type="number"]').length === 2, 'threshold controls');
    const inputs = document.querySelectorAll<HTMLInputElement>('input[type="number"]');
    assert.deepEqual(Array.from(inputs, (input) => input.value), ['72', '91']);
    assert.match(document.body.textContent ?? '', /Warning \(%\)/);
    assert.match(document.body.textContent ?? '', /Critical \(%\)/);

    inputs[0]!.value = '74';
    await React.act(async () => { inputs[0]!.dispatchEvent(new dom.window.FocusEvent('focusout', { bubbles: true })); });
    await waitUntil(React.act, () => changes.length === 1, 'warning threshold save');
    assert.deepEqual(changes, [['warningAt', 74]]);
  } finally {
    await React.act(async () => { root.unmount(); });
    dispose();
    cleanup();
    dom.window.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    }
  }
});

test('the rings open their detail on click, under them on the line and beside them in a sidebar', async () => {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  install('self', dom.window);
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'KeyboardEvent', 'getComputedStyle']) {
    install(key, key === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[key]);
  }
  install('IS_REACT_ACT_ENVIRONMENT', true);
  setLocale('en');
  const { apply, cleanup } = await loadClient();
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(dom.window.document.getElementById('root')!);
  let dispose = () => {};
  try {
    const window = (utilization: number) => ({ utilization, resets_at: new Date(Date.now() + 3_600_000).toISOString() });
    const now = Date.now();
    const day = 24 * 60 * 60_000;
    const entries = [
      {
        backend: 'claude', label: 'Claude', brand: 'anthropic', state: 'available', risk: 40,
        usage: {
          windows: { five_hour: window(40), seven_day: window(55) },
          extra: { is_enabled: true, utilization: 96, used_credits: 960, monthly_limit: 1000, currency: 'USD' },
        },
      },
      { backend: 'codex', label: 'Codex', brand: 'openai', state: 'available', risk: 75, usage: { windows: { five_hour: window(75), monthly: window(95) } } },
      { backend: 'copilot', label: 'GitHub Copilot', brand: 'github', state: 'available', risk: 35, usage: { windows: { monthly: window(35) } } },
      { backend: 'acp:antigravity@personal', label: 'Gemini', brand: null, state: 'available', risk: 20, usage: { windows: { daily: window(20), weekly: window(80) } } },
    ];
    const historyAt = now - day;
    const historyPoints = entries.map((entry, index) => ({
      backend: entry.backend, at: historyAt + index * 60_000, risk: 20 + index * 15,
    }));
    historyPoints.push(
      { backend: 'claude', at: now - 5 * day, risk: 10 },
      { backend: 'hidden', at: now - 2 * day, risk: 60 },
      { backend: 'claude', at: now - 8 * day, risk: 90 },
    );
    const registrations: Registration[] = [];
    dispose = apply({
      id: 'quota-monitor',
      slots: { register: (options: Registration['options'], Component: Registration['Component']) => { registrations.push({ options, Component }); return () => {}; } },
      api: async (path: string) => path === 'all'
        ? Response.json({ entries, thresholds: { warning: 70, critical: 90 }, highestRisk: { utilization: 96 } })
        : Response.json({ points: historyPoints }),
      settings: { set: async () => new Response(null) },
    });
    const widget = registrations.find((r) => r.options.slot === 'cockpit.widget')!;
    const rings = (orientation: string) => document.querySelector(`[data-quota-rings="${orientation}"]`);

    for (const [orientation, side] of [['vertical', 'right'], ['horizontal', 'below']] as const) {
      await React.act(async () => {
        root.render(React.createElement(widget.Component, { orientation, compact: true, handle: null }));
      });
      await waitUntil(React.act, () => (rings(orientation)?.querySelectorAll('[role="img"]').length ?? 0) > 0, `the ${orientation} rings`);
      const shown = rings(orientation)!;
      assert.ok(shown, `${orientation} rings`);
      assert.equal(shown.querySelectorAll('[role="img"]').length, entries.length, 'one ring per provider');
      assert.equal(shown.className.includes('flex-col'), orientation === 'vertical', 'stacked only in a column');
      const ringImages = Array.from(shown.querySelectorAll<HTMLElement>('[role="img"]'));
      assert.deepEqual(
        ringImages.map((ring) => ring.getAttribute('aria-label')),
        ['55% used', '95% used', '35% used', '80% used'],
        'rings reflect max utilization across inner short-term and outer weekly/monthly windows',
      );
      const [claudeRing, codexRing, copilotRing, geminiRingEl] = ringImages;
      assert.equal(claudeRing?.querySelectorAll('circle').length, 4, 'hourly + seven-day provider renders concentric outer and inner rings');
      assert.equal(codexRing?.querySelectorAll('circle').length, 4, 'hourly + monthly provider renders concentric outer and inner rings');
      assert.equal(copilotRing?.querySelectorAll('circle').length, 2, 'single-window monthly provider renders one ring');
      assert.deepEqual(
        Array.from(codexRing?.querySelectorAll('circle') ?? []).map((c) => Number(c.getAttribute('r'))),
        [15.5, 15.5, 11.5, 11.5],
        'dual-ring top-bar indicator renders outer (r=15.5) and inner (r=11.5) rings',
      );
      const codexArcs = Array.from(codexRing?.querySelectorAll('circle') ?? []).filter((_, idx) => idx % 2 === 1);
      assert.ok(
        Math.abs(Number(codexArcs[0]?.getAttribute('stroke-dashoffset')) - 2 * Math.PI * 15.5 * (1 - 0.95)) < 0.05,
        'outer ring shows monthly utilization (95%)',
      );
      assert.ok(
        Math.abs(Number(codexArcs[1]?.getAttribute('stroke-dashoffset')) - 2 * Math.PI * 11.5 * (1 - 0.75)) < 0.05,
        'inner ring shows five-hour utilization (75%)',
      );
      const claudeLogo = claudeRing?.querySelector<HTMLElement>(':scope > span.absolute');
      const copilotLogo = copilotRing?.querySelector<HTMLElement>(':scope > span.absolute');
      assert.ok(Math.abs(parseFloat(claudeLogo?.style.width ?? '0') - 34 * 0.36) < 0.01, 'dual-ring icon scales down to 0.36 * size');
      assert.ok(Math.abs(parseFloat(copilotLogo?.style.width ?? '0') - 34 * 0.44) < 0.01, 'single-ring icon uses 0.44 * size');
      const claudeMark = renderToStaticMarkup(React.createElement(UI_KIT.BrandMark, { brand: 'claude', className: 'size-full' }));
      assert.ok(claudeRing?.innerHTML.includes(claudeMark), 'Anthropic quota uses the Claude product mark');
      const openaiMark = renderToStaticMarkup(React.createElement(UI_KIT.BrandMark, { brand: 'openai', className: 'size-full' }));
      assert.ok(codexRing?.innerHTML.includes(openaiMark), 'Codex quota uses the OpenAI product mark');
      assert.ok(!document.querySelector('section'), 'no tile');

      const button = document.querySelector<HTMLButtonElement>('button[aria-label="Open LLM quotas"]')!;
      await React.act(async () => { button.click(); });
      const panel = document.querySelector<HTMLElement>('[role="dialog"]')!;
      assert.ok(panel, 'the detail opens on click');
      assert.equal(panel.style.width, '472px', 'compact popover uses a 472px width so full two-column provider names fit');
      assert.equal(panel.getAttribute('data-side'), side);
      assert.equal(button.getAttribute('aria-expanded'), 'true');
      assert.match(panel.textContent ?? '', /Claude/);
      assert.match(panel.textContent ?? '', /Codex/);
      assert.match(panel.textContent ?? '', /GitHub Copilot/);
      assert.match(panel.textContent ?? '', /Gemini/);
      assert.match(panel.textContent ?? '', /Daily/, 'Gemini daily usage keeps its source period label');
      assert.doesNotMatch(panel.textContent ?? '', /Gemini[\s\S]*5 hours/);
      assert.match(panel.textContent ?? '', /Weekly/);
      assert.match(panel.textContent ?? '', /80%/, 'weekly utilization determines Gemini risk');
      const claudeRow = Array.from(panel.querySelectorAll('span')).find((label) => label.textContent === 'Claude')?.parentElement;
      assert.match(claudeRow?.textContent ?? '', /96%/, 'enabled extra-credit utilization above every window determines row risk');
      assert.doesNotMatch(panel.textContent ?? '', /Thresholds|Warning \(%\)|Critical \(%\)/);
      assert.ok(!document.querySelector('[aria-label="Close"]'), 'no close icon in the compact detail');
      const geminiRing = geminiRingEl?.querySelector('svg');
      assert.equal(geminiRing?.querySelectorAll('circle').length, 4, 'daily + weekly provider renders concentric outer and inner rings');
      assert.equal(geminiRingEl?.getAttribute('aria-label'), '80% used');
      assert.equal(claudeRing?.getAttribute('aria-label'), '55% used', 'concentric ring aria-label reflects max across displayed rings');
      assert.equal(codexRing?.getAttribute('aria-label'), '95% used', 'outer monthly ring determines dual-ring max utilization');
      const logo = geminiRingEl?.querySelector<HTMLElement>(':scope > span.absolute');
      assert.ok(logo?.className.includes('place-items-center'), 'official provider logo is centered');
      assert.ok(Math.abs(parseFloat(logo?.style.width ?? '0') - 34 * 0.36) < 0.01, 'dual-ring provider logo is reduced to fit inside inner ring');
      const chart = panel.querySelector<SVGSVGElement>('svg[aria-label="Usage over the last seven days"]');
      assert.ok(chart, 'the seven-day chart stays visible in the detail');
      const [header, providers, footer] = Array.from(panel.firstElementChild?.children ?? []);
      assert.match(header?.textContent ?? '', /LLM quotas/, 'compact header stays pinned above providers');
      assert.match(providers?.className ?? '', /overflow-y-auto/, 'provider rows scroll independently');
      const measuredGrid = providers?.querySelector<HTMLElement>('[data-quota-grid="measured"]');
      assert.ok(measuredGrid?.className.includes('grid-cols-2'), 'measured providers render in a two-column tile grid');
      const measuredTiles = Array.from(measuredGrid?.querySelectorAll<HTMLElement>('[data-quota-tile]') ?? []);
      assert.equal(measuredTiles.length, entries.length, 'each measured provider renders in its own tile');
      const claudeTileRing = measuredTiles[0]?.querySelector<HTMLElement>('[role="img"]');
      const copilotTileRing = measuredTiles[2]?.querySelector<HTMLElement>('[role="img"]');
      assert.equal(claudeTileRing?.querySelectorAll('circle').length, 4, 'compact dual-window tile renders two concentric rings');
      assert.equal(copilotTileRing?.querySelectorAll('circle').length, 2, 'compact single-window tile renders one ring');
      assert.ok(
        Math.abs(parseFloat(claudeTileRing?.querySelector<HTMLElement>(':scope > span.absolute')?.style.width ?? '0') - 32 * 0.36) < 0.01,
        'compact dual-ring tile reduces icon to 0.36 * 32px',
      );
      assert.ok(
        Math.abs(parseFloat(copilotTileRing?.querySelector<HTMLElement>(':scope > span.absolute')?.style.width ?? '0') - 32 * 0.44) < 0.01,
        'compact single-ring tile scales icon to 0.44 * 32px',
      );
      for (const tile of measuredTiles) {
        assert.ok(tile.className.includes('flex') && tile.className.includes('flex-col'), 'measured tile stretches vertically as a flex column');
        const barStack = tile.querySelector<HTMLElement>('[data-quota-bars]');
        assert.ok(barStack, 'measured tile renders a window-bar stack');
        assert.ok(
          barStack.className.includes('mt-auto') && barStack.className.includes('flex-col') && barStack.className.includes('gap-1.5'),
          'window-bar stack is bottom-aligned so single-window bars align with adjacent multi-window tiles',
        );
      }
      assert.equal(providers?.querySelectorAll('[data-quota-rows="unmeasured"]').length, 0, 'no unmeasured section when every provider is measured');
      assert.ok(footer?.contains(chart), 'the seven-day chart stays pinned in the compact footer');
      const series = Array.from(chart.querySelectorAll<SVGPathElement>('path[data-series]'));
      assert.equal(series.length, entries.length, 'all visible providers have a line');
      assert.equal(chart.querySelectorAll('path').length, entries.length + 1, 'the chart includes only visible providers and the midline');
      assert.ok(!chart.querySelector('path[data-series="hidden"]'), 'hidden providers are omitted from the chart');
      assert.equal(chart.querySelectorAll('circle[data-series-point]').length, entries.length, 'each series renders a visible latest-point marker');
      assert.equal(chart.querySelector('circle[data-series-point="codex"]')?.getAttribute('r'), '3', 'single-snapshot series render a prominent dot');
      assert.equal(chart.querySelector('circle[data-series-point="claude"]')?.getAttribute('r'), '2.5', 'multi-point series render a subtle end-cap dot');
      assert.match(
        chart.querySelector('path[data-series="claude"]')?.getAttribute('d') ?? '',
        /^M\d+\.\d \d+\.\d L\d+\.\d \d+\.\d$/,
        'readings older than the seven-day window are excluded from the trend',
      );
      const strokeColors = series.map((line) => line.getAttribute('stroke') ?? '');
      assert.equal(new Set(strokeColors).size, entries.length, 'provider lines have distinct colors');
      assert.deepEqual(
        strokeColors,
        ['hsl(217 91% 60%)', 'hsl(0 84% 60%)', 'hsl(160 84% 34%)', 'hsl(271 91% 65%)'],
        'series use the dual-theme accessible palette',
      );
      const wcagContrast = (hsl: string, surfaceRgb: [number, number, number]): number => {
        const match = /^hsl\(([\d.]+)\s+([\d.]+)%\s+([\d.]+)%\)$/.exec(hsl);
        assert.ok(match, `expected space-separated hsl color, got ${hsl}`);
        const hDeg = Number(match[1]);
        const s = Number(match[2]) / 100;
        const l = Number(match[3]) / 100;
        const k = (n: number) => (n + hDeg / 30) % 12;
        const a = s * Math.min(l, 1 - l);
        const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
        const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
        const lum = ([r, g, b]: [number, number, number]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
        const l1 = lum([f(0), f(8), f(4)]);
        const l2 = lum(surfaceRgb);
        return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      };
      for (const stroke of strokeColors) {
        assert.ok(wcagContrast(stroke, [0x1d / 255, 0x20 / 255, 0x26 / 255]) >= 3, `${stroke} meets >= 3:1 contrast on dark popover surface`);
        assert.ok(wcagContrast(stroke, [1, 1, 1]) >= 3, `${stroke} meets >= 3:1 contrast on light popover surface`);
      }
      assert.equal(panel.querySelectorAll('[data-history-legend]').length, 0, 'no static legend is rendered below the trend chart');
      assert.equal(chart.hasAttribute('tabindex'), false, 'trend chart is not focusable or selectable');
      assert.equal(chart.hasAttribute('aria-keyshortcuts'), false, 'trend chart advertises no keyboard selection shortcuts');
      assert.equal(chart.getAttribute('class'), 'h-16 w-full select-none outline-none touch-pan-y', 'trend chart is non-selectable and carries no border or focus ring');
      const formatSnapshot = (ms: number) =>
        new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(ms));
      assert.ok(!panel.querySelector('[data-history-timestamp]'), 'no hovered snapshot timestamp renders while idle');
      assert.match(footer?.textContent ?? '', /last 7 days/, 'idle trend header shows last 7 days');
      const idleTooltip = panel.querySelector<HTMLElement>('[role="tooltip"]');
      assert.equal(idleTooltip?.textContent, 'Hover over the chart to inspect usage.', 'idle tooltip shows hover-only hint without static provider labels');
      assert.ok(idleTooltip?.firstElementChild?.className.includes('text-muted-foreground'), 'idle hint uses accessible muted foreground token');
      const hitArea = chart.firstElementChild;
      assert.equal(hitArea?.tagName.toLowerCase(), 'rect', 'the plot has a background hit area');
      assert.deepEqual(['x', 'y', 'width', 'height', 'fill', 'pointer-events'].map((name) => hitArea?.getAttribute(name)),
        ['0', '0', '300', '64', 'transparent', 'all'], 'the hit area covers the viewBox and receives pointer events');
      Object.defineProperty(chart, 'getBoundingClientRect', {
        value: () => ({ left: 0, top: 0, right: 300, bottom: 64, width: 300, height: 64, x: 0, y: 0, toJSON: () => ({}) }),
      });
      await React.act(async () => {
        hitArea!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, clientX: 257, clientY: 3 }));
        chart.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'End', bubbles: true }));
      });
      assert.ok(!chart.querySelector('[data-hover-guide]'), 'click and keyboard events do not select a point on the trend chart');
      assert.equal(panel.querySelector('[role="tooltip"]')?.textContent, 'Hover over the chart to inspect usage.');
      await React.act(async () => {
        hitArea!.dispatchEvent(new dom.window.MouseEvent('pointermove', { bubbles: true, clientX: 90, clientY: 3 }));
      });
      assert.equal(
        panel.querySelector('[data-history-timestamp]')?.textContent,
        formatSnapshot(now - 5 * day),
        'hovering older plot space shows the older snapshot timestamp in the Trend header',
      );
      assert.doesNotMatch(footer?.textContent ?? '', /last 7 days/, 'last 7 days is replaced by the hovered snapshot timestamp');
      assert.match(panel.querySelector('[role="tooltip"]')?.textContent ?? '', /Claude 10%/, 'blank plot space selects the older reading');
      await React.act(async () => {
        hitArea!.dispatchEvent(new dom.window.MouseEvent('pointermove', { bubbles: true, clientX: 257, clientY: 3 }));
      });
      const hoverGuide = chart.querySelector('[data-hover-guide]');
      assert.ok(hoverGuide, 'hover draws the time guide');
      assert.equal(hoverGuide.getAttribute('stroke-opacity'), '0.65', 'hover guide uses clear 0.65 stroke opacity');
      assert.equal(chart.querySelectorAll('[data-hover-point]').length, entries.length, 'hover marks each provider');
      const timestampEl = panel.querySelector<HTMLElement>('[data-history-timestamp]');
      assert.ok(timestampEl, 'hovered snapshot timestamp renders in the Trend header');
      assert.ok(
        entries.some((_, idx) => timestampEl.textContent === formatSnapshot(historyAt + idx * 60_000)),
        'Trend header shows the hovered snapshot date and time',
      );
      assert.ok(
        timestampEl.className.includes('font-medium')
          && timestampEl.className.includes('tabular-nums')
          && timestampEl.className.includes('text-foreground'),
        'Trend header timestamp renders in font-medium tabular-nums text-foreground',
      );
      assert.equal(timestampEl.style.color, '', 'Trend header timestamp never sets an inline color');
      const tooltip = panel.querySelector<HTMLElement>('[role="tooltip"]');
      assert.match(tooltip?.textContent ?? '', /Claude 20%/, 'moving across blank plot space updates the tooltip');
      assert.ok(!(tooltip?.textContent ?? '').includes(timestampEl.textContent ?? ''), 'tooltip shows provider KPIs without duplicating the timestamp');
      const tooltipItems = Array.from(tooltip?.querySelectorAll<HTMLElement>('[data-tooltip-item]') ?? []);
      assert.equal(tooltipItems.length, entries.length, 'hover tooltip renders an item per active series');
      for (const [index, entry] of entries.entries()) {
        assert.ok((tooltip?.textContent ?? '').includes(entry.label), `hover tooltip reveals ${entry.label}`);
        const itemEl = tooltipItems[index]!;
        assert.ok(itemEl.className.includes('text-foreground'), 'tooltip item wrapper uses text-foreground');
        assert.equal(itemEl.style.color, '', 'tooltip item wrapper never sets inline color');
        const swatch = itemEl.querySelector<HTMLElement>('[aria-hidden="true"]');
        assert.ok(swatch, 'tooltip item renders an aria-hidden color swatch dot');
        const expectedProbe = dom.window.document.createElement('span');
        expectedProbe.style.backgroundColor = strokeColors[index]!;
        assert.equal(swatch.style.backgroundColor, expectedProbe.style.backgroundColor, 'swatch dot carries the series color via backgroundColor');
        const labelSpan = itemEl.lastElementChild as HTMLElement | null;
        assert.ok(labelSpan?.className.includes('text-foreground'), 'tooltip label text uses text-foreground');
        assert.equal(labelSpan?.style.color ?? '', '', 'tooltip label text has no inline color style');
        assert.ok(labelSpan?.querySelector('.tabular-nums'), 'tooltip percentage uses tabular-nums');
      }
      assert.equal(tooltip?.nextElementSibling, chart, 'the tooltip stays in flow and cannot escape its layout');
      assert.doesNotMatch(tooltip?.className ?? '', /(?:^|\s)(?:absolute|fixed)(?:\s|$)/, 'the tooltip is not clipped by overflowing parents');
      await React.act(async () => {
        chart.dispatchEvent(new dom.window.MouseEvent('pointerout', { bubbles: true, relatedTarget: dom.window.document.body }));
      });
      assert.ok(!chart.querySelector('[data-hover-guide]'), 'pointer leave clears the time guide');
      assert.ok(!panel.querySelector('[data-history-timestamp]'), 'pointer leave clears the hovered snapshot timestamp');
      assert.match(footer?.textContent ?? '', /last 7 days/, 'pointer leave restores last 7 days in the Trend header');
      assert.equal(tooltip?.textContent, 'Hover over the chart to inspect usage.', 'pointer leave clears the usage KPIs');
      await React.act(async () => { button.click(); });
      assert.ok(!document.querySelector('[role="dialog"]'), 'a second click closes it');
    }
  } finally {
    await React.act(async () => { root.unmount(); });
    dispose();
    cleanup();
    dom.window.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    }
  }
});

test('another person signing in drops the quotas read for the previous account and reads this one\'s', async () => {
  setLocale('en');
  announceAccount('alice');
  const { apply, cleanup } = await loadClient();
  const reads: string[] = [];
  let account = 'alice';
  // The previous account's reading, still in flight when the account changes.
  let releaseLate: (() => void) | null = null;
  const entry = (backend: string) => ({ backend, label: backend, brand: backend, state: 'available', risk: 10, usage: { windows: {} } });
  let dispose = () => {};
  try {
    const registrations: Registration[] = [];
    dispose = apply({
      id: 'quota-monitor',
      slots: { register: (options: Registration['options'], Component: Registration['Component']) => { registrations.push({ options, Component }); return () => {}; } },
      api: async (path: string) => {
        const who = account;
        reads.push(`${who}:${path}`);
        if (path === 'history') return Response.json({ points: [] });
        if (who === 'alice' && path === 'all?refresh=1') {
          await new Promise<void>((resolve) => { releaseLate = resolve; });
        }
        return Response.json({ entries: [entry(who === 'alice' ? 'alice-claude' : 'bob-codex')], thresholds: { warning: 70, critical: 90 } });
      },
      settings: { set: async () => new Response(null) },
    });
    const widget = registrations.find((r) => r.options.slot === 'cockpit.widget')!;
    const { createRoot } = await import('react-dom/client');
    const { JSDOM } = await import('jsdom');
    const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
    const saved = new Map<string, PropertyDescriptor | undefined>();
    const install = (key: string, value: unknown) => {
      saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
      Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
    };
    install('self', dom.window);
    for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'KeyboardEvent', 'getComputedStyle']) {
      install(key, key === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[key]);
    }
    install('IS_REACT_ACT_ENVIRONMENT', true);
    const root = createRoot(dom.window.document.getElementById('root')!);
    const shown = () => document.querySelector('section')?.textContent ?? '';
    try {
      await React.act(async () => { root.render(React.createElement(widget.Component, { orientation: 'vertical', handle: null })); });
      await waitUntil(React.act, () => shown().includes('alice-claude'), 'alice\'s quotas');

      // A reading for alice starts (the refresh button), then bob signs in before it lands.
      const refresh = document.querySelector<HTMLButtonElement>('button[aria-label="Refresh"]');
      assert.ok(refresh, 'the tile\'s refresh button');
      await React.act(async () => { refresh.click(); });
      await waitUntil(React.act, () => releaseLate !== null, 'alice\'s second reading in flight');
      account = 'bob';
      await React.act(async () => { announceAccount('bob'); });
      assert.doesNotMatch(shown(), /alice-claude/, 'the previous account\'s quotas are gone at once');
      await waitUntil(React.act, () => shown().includes('bob-codex'), 'bob\'s quotas');

      // The late answer for alice lands: it shows nothing.
      await React.act(async () => { releaseLate!(); await new Promise((r) => setTimeout(r, 20)); });
      assert.match(shown(), /bob-codex/);
      assert.doesNotMatch(shown(), /alice-claude/, 'a reading of the previous account is dropped');
    } finally {
      await React.act(async () => { root.unmount(); });
      dom.window.close();
      for (const [key, descriptor] of saved) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else delete (globalThis as Record<string, unknown>)[key];
      }
    }
  } finally {
    dispose();
    cleanup();
    announceAccount(null);
  }
});

test('cockpit widget separates measured two-column tiles from unmeasured rows, marks single-point trends and resolves Mistral Vibe brand', async () => {
  setLocale('en');
  const { apply, cleanup } = await loadClient();
  const now = Date.now();
  const entries = [
    {
      backend: 'claude',
      label: 'Claude',
      brand: 'anthropic',
      state: 'available',
      risk: 42,
      usage: {
        windows: {
          five_hour: { utilization: 42, resets_at: '2026-09-04T18:00:00Z' },
          seven_day: { utilization: 18, resets_at: '2026-09-09T00:00:00Z' },
        },
        extra: null,
      },
    },
    {
      backend: 'codex',
      label: 'Codex',
      brand: null,
      state: 'stale',
      stale: true,
      risk: 64,
      error: 'rate limited',
      usage: {
        windows: {
          five_hour: { utilization: 64, resets_at: '2026-09-04T19:00:00Z' },
        },
        extra: null,
      },
    },
    {
      backend: 'acp:mistral-vibe',
      label: 'Mistral Vibe',
      brand: null,
      state: 'unsupported',
      risk: null,
      usage: null,
    },
    {
      backend: 'copilot',
      label: 'GitHub Copilot',
      brand: null,
      state: 'disconnected',
      risk: null,
      usage: null,
    },
    {
      backend: 'grok',
      label: 'Grok',
      brand: 'xai',
      state: 'unavailable',
      risk: null,
      error: 'upstream timeout',
      usage: null,
    },
  ];
  const history = {
    retentionDays: 90,
    points: [
      { at: now - 5 * 60_000, backend: 'claude', risk: 42 },
    ],
  };
  const registrations: Registration[] = [];
  const dispose = apply({
    id: 'quota-monitor',
    slots: { register: (options: Registration['options'], Component: Registration['Component']) => { registrations.push({ options, Component }); return () => {}; } },
    api: async (path: string) => Response.json(path === 'history' ? history : { entries, thresholds: { warning: 70, critical: 90 } }),
    settings: { set: async () => new Response(null) },
  });
  const widget = registrations.find((r) => r.options.slot === 'cockpit.widget')!;
  const { createRoot } = await import('react-dom/client');
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  install('self', dom.window);
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'SVGElement', 'getComputedStyle']) {
    install(key, key === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[key]);
  }
  install('IS_REACT_ACT_ENVIRONMENT', true);
  const root = createRoot(dom.window.document.getElementById('root')!);
  try {
    await React.act(async () => {
      root.render(React.createElement(widget.Component, { orientation: 'vertical', handle: null }));
    });
    await waitUntil(React.act, () => Boolean(document.querySelector('[data-quota-grid="measured"]')), 'quota rows rendered');

    const measuredGrid = document.querySelector<HTMLElement>('[data-quota-grid="measured"]');
    const unmeasuredRows = document.querySelector<HTMLElement>('[data-quota-rows="unmeasured"]');
    assert.ok(measuredGrid, 'measured providers render in their grid container');
    assert.ok(unmeasuredRows, 'unmeasured providers render in their compact list container');
    assert.ok(measuredGrid.className.includes('grid-cols-2'), 'measured providers use a 2-column grid');
    assert.equal(measuredGrid.nextElementSibling, unmeasuredRows, 'unmeasured rows render below the measured 2-column grid');
    assert.deepEqual(
      Array.from(measuredGrid.querySelectorAll<HTMLElement>('[data-quota-tile]')).map((el) => el.getAttribute('data-quota-tile')),
      ['claude', 'codex'],
      'available and stale providers with windows render as measured tiles',
    );
    assert.deepEqual(
      Array.from(unmeasuredRows.querySelectorAll<HTMLElement>('[data-quota-row]')).map((el) => el.getAttribute('data-quota-row')),
      ['acp:mistral-vibe', 'copilot', 'grok'],
      'unsupported, disconnected and unavailable providers render as compact rows below',
    );

    const mistralRow = unmeasuredRows.querySelector<HTMLElement>('[data-quota-row="acp:mistral-vibe"]');
    assert.ok(mistralRow, 'Mistral Vibe row is rendered');
    assert.match(mistralRow.textContent ?? '', /Mistral Vibe/);
    assert.match(mistralRow.textContent ?? '', /no probe for this provider/);
    assert.doesNotMatch(mistralRow.textContent ?? '', /unknown/, 'unsupported provider without risk omits the unknown label');
    assert.equal(
      mistralRow.querySelectorAll('div.flex.items-baseline > span').length,
      1,
      'unsupported provider header renders only the provider label span',
    );
    const mistralLogo = mistralRow.querySelector<HTMLElement>('[role="img"] > span.absolute');
    assert.ok(mistralLogo, 'Mistral Vibe ring logo container exists');
    assert.doesNotMatch(mistralLogo.textContent ?? '', /\?/, 'Mistral Vibe never falls back to a question mark');
    assert.ok(
      mistralLogo.querySelector('svg path[d^="M3.428 3.4"]'),
      'Mistral Vibe resolves the official mistral BrandMark icon when brand is null',
    );

    const copilotRow = unmeasuredRows.querySelector<HTMLElement>('[data-quota-row="copilot"]');
    assert.match(copilotRow?.textContent ?? '', /unknown/, 'disconnected provider still shows unknown quota');
    assert.match(copilotRow?.textContent ?? '', /Not signed in/);
    assert.match(copilotRow?.textContent ?? '', /copilot login/);

    const grokRow = unmeasuredRows.querySelector<HTMLElement>('[data-quota-row="grok"]');
    assert.match(grokRow?.textContent ?? '', /unknown/, 'unavailable provider still shows unknown quota');
    assert.match(grokRow?.textContent ?? '', /probe temporarily unavailable/);
    assert.match(grokRow?.textContent ?? '', /upstream timeout/);

    const chart = document.querySelector<SVGSVGElement>('svg[aria-label="Usage over the last seven days"]');
    assert.ok(chart, 'seven-day history chart renders');
    assert.equal(chart.hasAttribute('tabindex'), false, 'cockpit trend chart is not focusable');
    assert.equal(document.querySelectorAll('[data-history-legend]').length, 0, 'no static legend renders below the cockpit trend chart');
    const singleDot = chart.querySelector<SVGCircleElement>('circle[data-series-point="claude"]');
    assert.ok(singleDot, 'single-snapshot provider renders a visible point marker');
    assert.equal(singleDot.getAttribute('r'), '3');
    assert.equal(Number(singleDot.getAttribute('cy')).toFixed(2), (56 - 42 * 0.48).toFixed(2), 'dot sits at exact consumption height');
    Object.defineProperty(chart, 'getBoundingClientRect', {
      value: () => ({ left: 0, top: 0, right: 300, bottom: 64, width: 300, height: 64, x: 0, y: 0, toJSON: () => ({}) }),
    });
    await React.act(async () => {
      chart.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    });
    assert.equal(document.querySelector('[role="tooltip"]')?.textContent, 'Hover over the chart to inspect usage.', 'keyboard events do not select chart points');
    await React.act(async () => {
      chart.firstElementChild!.dispatchEvent(new dom.window.MouseEvent('pointermove', { bubbles: true, clientX: 295, clientY: 10 }));
    });
    assert.equal(
      document.querySelector('[data-history-timestamp]')?.textContent,
      new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(now - 5 * 60_000)),
      'cockpit trend header shows hovered snapshot timestamp',
    );
    assert.equal(document.querySelector('[role="tooltip"]')?.textContent, 'Claude 42%', 'hovering over the timeline reveals provider label and percentage in tooltip');
    await React.act(async () => {
      chart.dispatchEvent(new dom.window.MouseEvent('pointerout', { bubbles: true, relatedTarget: dom.window.document.body }));
    });
    assert.ok(!document.querySelector('[data-history-timestamp]'), 'leaving the cockpit chart clears hovered timestamp');
    assert.equal(document.querySelector('[role="tooltip"]')?.textContent, 'Hover over the chart to inspect usage.', 'leaving the chart resets the tooltip');
  } finally {
    await React.act(async () => { root.unmount(); });
    dispose();
    cleanup();
    dom.window.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    }
  }
});

test('monthly and >6-day quota resets render calendar dates while short-term and weekly resets keep weekdays', async () => {
  setLocale('en');
  const { apply, cleanup } = await loadClient();
  const now = Date.now();
  const day = 24 * 60 * 60_000;
  const fiveHourIso = new Date(now + 3 * 3_600_000).toISOString();
  const sevenDayNearIso = new Date(now + 4 * day).toISOString();
  const sevenDayFarIso = new Date(now + 7 * day).toISOString();
  const monthlyNearIso = new Date(now + 2 * day).toISOString();

  const formatCalendar = (iso: string) =>
    new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
  const formatWeekday = (iso: string) =>
    new Intl.DateTimeFormat('en', { weekday: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));

  const entries = [
    {
      backend: 'claude',
      label: 'Claude',
      brand: 'anthropic',
      state: 'available',
      risk: 50,
      usage: {
        windows: {
          five_hour: { utilization: 25, resets_at: fiveHourIso },
          seven_day: { utilization: 50, resets_at: sevenDayNearIso },
        },
        extra: null,
      },
    },
    {
      backend: 'copilot',
      label: 'GitHub Copilot',
      brand: 'github',
      state: 'available',
      risk: 35,
      usage: {
        windows: {
          monthly: { utilization: 35, resets_at: monthlyNearIso },
        },
        extra: null,
      },
    },
    {
      backend: 'codex',
      label: 'Codex',
      brand: 'openai',
      state: 'available',
      risk: 60,
      usage: {
        windows: {
          seven_day: { utilization: 60, resets_at: sevenDayFarIso },
        },
        extra: null,
      },
    },
  ];

  const registrations: Registration[] = [];
  const dispose = apply({
    id: 'quota-monitor',
    slots: { register: (options: Registration['options'], Component: Registration['Component']) => { registrations.push({ options, Component }); return () => {}; } },
    api: async (path: string) => Response.json(path === 'history' ? { points: [] } : { entries, thresholds: { warning: 70, critical: 90 } }),
    settings: { set: async () => new Response(null) },
  });
  const widget = registrations.find((r) => r.options.slot === 'cockpit.widget')!;
  const { createRoot } = await import('react-dom/client');
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  install('self', dom.window);
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'SVGElement', 'getComputedStyle']) {
    install(key, key === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[key]);
  }
  install('IS_REACT_ACT_ENVIRONMENT', true);
  const root = createRoot(dom.window.document.getElementById('root')!);
  try {
    await React.act(async () => {
      root.render(React.createElement(widget.Component, { orientation: 'vertical', handle: null }));
    });
    await waitUntil(React.act, () => Boolean(document.querySelector('[data-quota-grid="measured"]')), 'measured quota tiles rendered');

    const claudeTile = document.querySelector<HTMLElement>('[data-quota-tile="claude"]');
    const copilotTile = document.querySelector<HTMLElement>('[data-quota-tile="copilot"]');
    const codexTile = document.querySelector<HTMLElement>('[data-quota-tile="codex"]');
    assert.ok(claudeTile && copilotTile && codexTile, 'all three provider tiles rendered');

    const claudeText = claudeTile.textContent ?? '';
    assert.ok(claudeText.includes(formatWeekday(fiveHourIso)), 'five_hour reset uses weekday format');
    assert.ok(!claudeText.includes(formatCalendar(fiveHourIso)), 'five_hour reset omits month/day calendar date');
    assert.ok(claudeText.includes(formatWeekday(sevenDayNearIso)), 'seven_day reset within 6 days uses weekday format');
    assert.ok(!claudeText.includes(formatCalendar(sevenDayNearIso)), 'seven_day reset within 6 days omits calendar date');

    const copilotText = copilotTile.textContent ?? '';
    assert.ok(copilotText.includes(formatCalendar(monthlyNearIso)), 'monthly window renders calendar month + day even when < 6 days away');
    assert.ok(!copilotText.includes(formatWeekday(monthlyNearIso)), 'monthly window does not render weekday-only format');

    const codexText = codexTile.textContent ?? '';
    assert.ok(codexText.includes(formatCalendar(sevenDayFarIso)), 'reset more than 6 days away renders calendar month + day');
    assert.ok(!codexText.includes(formatWeekday(sevenDayFarIso)), 'reset more than 6 days away omits weekday-only format');
  } finally {
    await React.act(async () => { root.unmount(); });
    dispose();
    cleanup();
    dom.window.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    }
  }
});
