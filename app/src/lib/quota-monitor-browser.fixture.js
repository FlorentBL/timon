import React from 'react';
import { createRoot } from 'react-dom/client';
import { apply } from '../../../examples/plugin-quota-monitor/lib/client.js';

const now = Date.now();
const monthlyResetIso = new Date(now + 18 * 86400000).toISOString();
const formatSnapshot = (ms) => new Intl.DateTimeFormat('en', {
  month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
}).format(new Date(ms));
const expectedMonthlyReset = formatSnapshot(monthlyResetIso);
const entries = [
  ...Array.from({ length: 14 }, (_, i) => ({
    backend: `provider-${i}`,
    label: i === 1 ? 'Antigravity (Google)' : `Provider ${i}`,
    brand: 'unknown',
    state: 'available',
    risk: i === 1 ? 100 : 40,
    usage: {
      windows: i === 0
        ? {
            five_hour: { utilization: 25, resets_at: new Date(now + 3600000).toISOString() },
            weekly: { utilization: 40, resets_at: new Date(now + 86400000).toISOString() },
          }
        : { monthly: { utilization: i === 1 ? 100 : 40, resets_at: monthlyResetIso } },
    },
  })),
  {
    backend: 'acp:mistral-vibe',
    label: 'Mistral Vibe',
    brand: null,
    state: 'unsupported',
    risk: null,
    usage: null,
  },
];
const registrations = [];
apply({
  id: 'quota-monitor',
  slots: { register: (options, Component) => { registrations.push({ options, Component }); return () => {}; } },
  api: async (path) => path === 'history'
    ? Response.json({ points: [{ backend: 'provider-0', at: now - 3600000, risk: 20 }, { backend: 'provider-0', at: now, risk: 40 }] })
    : Response.json({ entries, thresholds: { warning: 70, critical: 90 }, highestRisk: { utilization: 40 } }),
  settings: { set: async () => new Response(null) },
});
const Widget = registrations.find(({ options }) => options.slot === 'cockpit.widget').Component;
createRoot(document.getElementById('root')).render(React.createElement(Widget, { orientation: 'horizontal', compact: true }));

const assert = (condition, message) => { if (!condition) throw new Error(message); };
const frame = () => new Promise((resolve) => setTimeout(resolve, 30));
const close = (a, b) => Math.abs(a - b) < 1;
// AnchoredPopover opens with a motion-safe zoom-in-95 keyframe that scales getBoundingClientRect() until it finishes.
const settle = async (element) => {
  await frame();
  const animations = element.getAnimations({ subtree: true });
  if (animations.length > 0) {
    await Promise.all(animations.map((animation) => animation.finished.catch(() => {})));
  }
  await frame();
};
window.quotaTest = {
  async open() {
    for (let i = 0; i < 100 && document.querySelectorAll('[data-quota-rings] [role="img"]').length < entries.length; i++) await frame();
    assert(document.querySelectorAll('[data-quota-rings] [role="img"]').length === entries.length, 'providers did not load');
    document.querySelector('button[aria-label="Open LLM quotas"]').click();
    for (let i = 0; i < 100 && !document.querySelector('[role="dialog"] section'); i++) await frame();
    const panel = document.querySelector('[role="dialog"]');
    assert(panel?.querySelector('section')?.textContent.includes('Trend'), 'trend did not load');
    await settle(panel);
  },
  async check(height) {
    for (let i = 0; i < 100 && !close(window.innerHeight, height); i++) await frame();
    assert(close(window.innerHeight, height), `viewport did not resize to ${height}px`);
    const panel = document.querySelector('[role="dialog"]');
    assert(panel, 'popover is missing');
    await settle(panel);
    const expected = Math.min((window.visualViewport?.height || window.innerHeight) * 0.68, 640);
    for (let i = 0; i < 20 && !close(parseFloat(getComputedStyle(panel).maxHeight), expected); i++) await frame();
    const layout = panel.firstElementChild;
    const [header, providers, footer] = layout.children;
    assert(header.textContent.includes('LLM quotas'), 'header is missing');
    assert(footer.textContent.includes('Trend') && footer.textContent.includes('last 7 days'), 'trend footer is missing');
    assert([...footer.querySelectorAll('svg path')].some((path) => /^M.*L/.test(path.getAttribute('d') ?? '')),
      'trend needs at least two history points');
    assert(panel.offsetWidth === 472, 'popover layout width is not 472px');
    assert(getComputedStyle(panel).transform === 'none', 'popover entry transform did not settle');
    assert(close(panel.getBoundingClientRect().width, 472), 'popover width is not 472px');
    assert(!footer.querySelector('[data-history-legend]'), 'static legend must not render below trend');
    const [firstTile, secondTile] = providers.querySelectorAll('[data-quota-tile]');
    const firstTileRing = firstTile.querySelector('[role="img"]');
    const secondTileRing = secondTile.querySelector('[role="img"]');
    assert(firstTileRing.querySelectorAll('circle').length === 4, 'dual-window tile must render concentric outer and inner rings');
    assert(secondTileRing.querySelectorAll('circle').length === 2, 'single-window tile must render a single ring');
    const firstIconRect = firstTileRing.querySelector(':scope > span.absolute').getBoundingClientRect();
    const secondIconRect = secondTileRing.querySelector(':scope > span.absolute').getBoundingClientRect();
    const firstRingRect = firstTileRing.getBoundingClientRect();
    assert(close(firstRingRect.width, 32) && close(firstRingRect.height, 32), 'compact tile ring is not 32x32px');
    assert(close(firstIconRect.width, 32 * 0.36), 'dual-ring tile icon did not scale to 0.36 * size');
    assert(close(secondIconRect.width, 32 * 0.44), 'single-ring tile icon did not scale to 0.44 * size');
    // At size 32 with stroke 3 and 1px gap, inner ring inner diameter is 18px (radius 9px from ring center).
    const innerOpeningLeft = firstRingRect.left + (32 - 18) / 2;
    const innerOpeningRight = firstRingRect.right - (32 - 18) / 2;
    assert(
      firstIconRect.left >= innerOpeningLeft && firstIconRect.right <= innerOpeningRight,
      'reduced dual-ring icon clips against inner ring track',
    );
    const antigravityTitle = secondTile.querySelector('span[title="Antigravity (Google)"]');
    assert(antigravityTitle, 'Antigravity (Google) tile title is missing');
    assert(
      antigravityTitle.scrollWidth <= antigravityTitle.clientWidth,
      `Antigravity (Google) truncated at 472px (${antigravityTitle.scrollWidth} > ${antigravityTitle.clientWidth})`,
    );
    const firstBars = [...firstTile.querySelectorAll('[data-quota-bars] > div')];
    const secondBars = [...secondTile.querySelectorAll('[data-quota-bars] > div')];
    assert(firstBars.length === 2 && secondBars.length === 1, 'first row must pair multi-window and single-window tiles');
    const monthlyLabelRow = secondBars[0].firstElementChild;
    const [monthlyNameEl, monthlyResetEl] = monthlyLabelRow.children;
    assert(monthlyResetEl.textContent === expectedMonthlyReset, `monthly reset did not render calendar date (${monthlyResetEl.textContent} !== ${expectedMonthlyReset})`);
    assert(monthlyNameEl.scrollWidth <= monthlyNameEl.clientWidth, 'Monthly window label truncated alongside calendar date');
    assert(monthlyResetEl.scrollWidth <= monthlyResetEl.clientWidth, 'monthly calendar reset date clipped');
    assert(monthlyLabelRow.scrollWidth <= monthlyLabelRow.clientWidth, 'monthly label row overflowed 2-column tile');
    assert(
      close(firstBars.at(-1).getBoundingClientRect().bottom, secondBars[0].getBoundingClientRect().bottom),
      'single-window consumption bar is not bottom-aligned with adjacent multi-window tile',
    );
    assert(
      firstBars[0].getBoundingClientRect().top + 4 < secondBars[0].getBoundingClientRect().top,
      'single-window bar did not push down below adjacent top window bar',
    );
    const mistralRow = providers.querySelector('[data-quota-row="acp:mistral-vibe"]');
    assert(mistralRow && mistralRow.textContent.includes('no probe for this provider'), 'unsupported provider subtitle missing');
    assert(!mistralRow.textContent.includes('unknown'), 'unsupported provider must not display unknown badge');
    assert(close(parseFloat(getComputedStyle(panel).maxHeight), expected), `maxHeight is not ${expected}px`);
    assert(providers.scrollHeight > providers.clientHeight, 'provider list must overflow');
    assert(getComputedStyle(providers).overflowY === 'auto', 'provider list is not scrollable');
    providers.scrollTop = 0;
    await frame();
    const before = [header, footer, providers.firstElementChild].map((element) => element.getBoundingClientRect().top);
    providers.scrollTop = providers.scrollHeight;
    await frame();
    const after = [header, footer, providers.firstElementChild].map((element) => element.getBoundingClientRect().top);
    assert(providers.scrollTop > 0 && after[2] < before[2], 'provider rows did not scroll');
    assert(close(before[0], after[0]) && close(before[1], after[1]), 'header or trend moved while scrolling');
    assert(panel.scrollTop === 0, 'outer popover scrolled');
    const chart = footer.querySelector('svg[role="img"]');
    const tooltip = footer.querySelector('[role="tooltip"]');
    const chartBox = chart.getBoundingClientRect();
    assert(chartBox.width > 0, 'trend chart has no layout width');
    assert(!chart.hasAttribute('tabindex'), 'trend chart must not be focusable');
    assert(!chart.hasAttribute('aria-keyshortcuts'), 'trend chart must not advertise keyboard shortcuts');
    const chartStyle = getComputedStyle(chart);
    assert(chartStyle.userSelect === 'none', 'trend chart must not be selectable');
    assert(
      chartStyle.borderTopWidth === '0px'
        && chartStyle.borderRightWidth === '0px'
        && chartStyle.borderBottomWidth === '0px'
        && chartStyle.borderLeftWidth === '0px'
        && chartStyle.boxShadow === 'none'
        && (chartStyle.outlineStyle === 'none' || chartStyle.outlineColor === 'rgba(0, 0, 0, 0)'),
      'trend chart must not render a border or focus outline',
    );
    chart.dispatchEvent(new MouseEvent('click', {
      bubbles: true, clientX: chartBox.right, clientY: chartBox.top + chartBox.height / 2,
    }));
    chart.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    await frame();
    assert(
      !chart.querySelector('[data-hover-guide]')
        && !footer.querySelector('[data-history-timestamp]')
        && tooltip.textContent === 'Hover over the chart to inspect usage.',
      'clicking or pressing keys must not select the trend chart',
    );
    const chartTopBeforeHover = chart.getBoundingClientRect().top;
    chart.dispatchEvent(new PointerEvent('pointermove', {
      bubbles: true, clientX: chartBox.left + chartBox.width * 0.5, clientY: chartBox.top + chartBox.height / 2,
    }));
    await frame();
    const olderTimestamp = footer.querySelector('[data-history-timestamp]');
    assert(
      olderTimestamp && olderTimestamp.textContent === formatSnapshot(now - 3600000),
      `trend hover did not show older snapshot timestamp in header (${olderTimestamp?.textContent})`,
    );
    assert(!footer.textContent.includes('last 7 days'), 'last 7 days did not yield to hovered snapshot timestamp');
    assert(!tooltip.textContent.includes(olderTimestamp.textContent), 'tooltip must not duplicate snapshot timestamp');
    assert(close(chart.getBoundingClientRect().top, chartTopBeforeHover), 'hovered timestamp shifted trend layout');
    assert(tooltip.textContent.includes('Provider 0 20%'), 'trend hover did not inspect older point');
    chart.dispatchEvent(new PointerEvent('pointermove', {
      bubbles: true, clientX: chartBox.right, clientY: chartBox.top + chartBox.height / 2,
    }));
    await frame();
    const latestTimestamp = footer.querySelector('[data-history-timestamp]');
    assert(
      latestTimestamp && latestTimestamp.textContent === formatSnapshot(now),
      `trend hover did not show latest snapshot timestamp in header (${latestTimestamp?.textContent})`,
    );
    assert(
      getComputedStyle(latestTimestamp).color === getComputedStyle(antigravityTitle).color,
      'hovered timestamp does not use foreground contrast color',
    );
    assert(tooltip.textContent.includes('Provider 0 40%'), 'trend hover did not inspect latest point');
    const tooltipItem = tooltip.querySelector('[data-tooltip-item="provider-0"]');
    const tooltipSwatch = tooltipItem?.querySelector('[aria-hidden="true"]');
    assert(tooltipItem && tooltipSwatch, 'tooltip item or swatch missing');
    assert(tooltipItem.style.color === '', 'tooltip item must not set inline color');
    assert(getComputedStyle(tooltipSwatch).backgroundColor !== 'rgba(0, 0, 0, 0)', 'tooltip swatch has no background color');
    assert(
      getComputedStyle(tooltipItem).color === getComputedStyle(antigravityTitle).color,
      'tooltip item text does not use foreground contrast color',
    );
    chart.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, relatedTarget: document.body }));
    await frame();
    assert(
      !chart.querySelector('[data-hover-guide]')
        && !footer.querySelector('[data-history-timestamp]')
        && footer.textContent.includes('last 7 days')
        && tooltip.textContent === 'Hover over the chart to inspect usage.',
      'trend hover did not reset on leave',
    );
    const box = panel.getBoundingClientRect();
    assert(header.getBoundingClientRect().top >= box.top - 1 && footer.getBoundingClientRect().bottom <= box.bottom + 1,
      'header or trend is clipped');
    return { maxHeight: expected, scrollTop: providers.scrollTop };
  },
  async outside() {
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    await frame();
    assert(!document.querySelector('[role="dialog"]'), 'outside press did not close the popover');
  },
};
