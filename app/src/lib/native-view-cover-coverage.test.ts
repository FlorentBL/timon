import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { islandsUnderPopups, POPUP_REACH_PX } from './island-cover';

/**
 * Electron paints the native browser view above the whole DOM (TIM-0130): a
 * surface the app floats above its islands, if it does not say so, opens
 * under the browser's page. It came back twice — hand-written portals first,
 * then the island popups (a floating terminal, 18/12/2026) — so this scan
 * fails on a new floating surface that does not pose `<NativeViewCover />`
 * (or call `coverNativeViews`):
 *
 * 1. every `createPortal(` — a portal to `<body>` escapes the island it was
 *    opened from, whose content is clipped (`contain: layout paint`);
 * 2. every Radix floating primitive whose content the file renders itself
 *    (the `ui/` wrappers pose the marker for whoever uses them);
 * 3. every `fixed` dialog, menu or listbox: outside an island (the shell, the
 *    widget host) it lies over the browser's island too;
 * 4. whatever hosts a native view reads both signals: the app's covers and the
 *    popup islands over its own island.
 *
 * Deliberate exceptions name their reason below. Tooltips, toasts, banners and
 * the folded popups' tray stay out on purpose: shown on a hover or for good,
 * they would freeze the browser all the time.
 */

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..');
const COVERS = /\bNativeViewCover\b|\bcoverNativeViews\(/;

/** Portals that float nothing interactive above the islands. */
const PORTAL_EXEMPT: Record<string, string> = {
  'app/agents/agents-client.tsx': 'mascots and bar slots portalled into elements of the page, in place',
  'components/agent-editor/agent-menu.tsx': 'portals an empty trigger anchor; the menu is the ui/ wrapper',
  'plugins-client/bots/bots-rail.tsx': 'portals an empty trigger anchor; the menu is the ui/ wrapper',
  'components/background/background-provider.tsx': 'the wallpaper, under everything',
  'components/chat/quote-selection.tsx': 'a passing button beside every text selection, like a tooltip',
  'components/window-frame.tsx': 'the window controls, drawn for good in the title strip',
  'plugins-client/machines/switcher.tsx': 'a banner, shown for good',
  'components/islands/island-drop-layer.tsx': 'drawn during an island drag, which detaches the view itself (useIslandGesture)',
  'components/islands/island-workspace.tsx': 'the window-move layer (useIslandGesture) and the folded popups\' tray (deliberately out)',
  'app/agents/workspace-sheet.tsx': 'the sheet is SteppedSheet, which poses the marker in bottom-sheet.tsx',
};

/** Fixed dialogs or menus that are not floating surfaces. */
const FIXED_EXEMPT: Record<string, string> = {};

const RADIX_FLOATING = /@radix-ui\/react-(dialog|alert-dialog|dropdown-menu|context-menu|popover|hover-card|menubar|select|navigation-menu)['"]/;
const RADIX_CONTENT = /\.(Content|SubContent|Portal)\b|\{[^}]*\b(Content|SubContent|Portal)\b[^}]*\}\s*from\s*['"]@radix-ui/;
const FLOATING_ROLE = /role=["'](dialog|alertdialog|menu|listbox)["']/;
const FIXED_CLASS = /['"`\s]fixed\s/;

function sources(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) sources(path, out);
    else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts')) out.push(path);
  }
  return out;
}

const files = sources(SRC).map((path) => ({ file: relative(SRC, path).split(sep).join('/'), text: readFileSync(path, 'utf8') }));

function uncovered(match: (text: string) => boolean, exempt: Record<string, string>): string[] {
  return files.filter(({ file, text }) => match(text) && !COVERS.test(text) && !(file in exempt)).map(({ file }) => file);
}

/** A `fixed` class within a few lines of a dialog/menu role: the same element, in practice. */
function fixedFloating(text: string): boolean {
  const lines = text.split('\n');
  return lines.some((line, i) => FLOATING_ROLE.test(line) && lines.slice(Math.max(0, i - 4), i + 5).some((near) => FIXED_CLASS.test(near)));
}

test('every portal poses NativeViewCover or names why not', () => {
  assert.deepEqual(uncovered((text) => text.includes('createPortal('), PORTAL_EXEMPT), []);
});

test('every Radix floating content rendered outside ui/ poses NativeViewCover', () => {
  assert.deepEqual(uncovered((text) => RADIX_FLOATING.test(text) && RADIX_CONTENT.test(text), {}), []);
});

test('every fixed dialog, menu or listbox poses NativeViewCover', () => {
  assert.deepEqual(uncovered(fixedFloating, FIXED_EXEMPT), []);
});

test('the exemptions still name files that need them', () => {
  for (const file of [...Object.keys(PORTAL_EXEMPT), ...Object.keys(FIXED_EXEMPT)]) {
    const source = files.find((candidate) => candidate.file === file);
    assert.ok(source, `${file} is gone: drop its exemption`);
    assert.ok(!COVERS.test(source.text), `${file} poses the marker now: drop its exemption`);
  }
});

test('whatever hosts a native view hears the covers and the popup islands over it', () => {
  const hosts = files.filter(({ text }) => /desktopBridge\(\)\?\.browser/.test(text) && /\.attach\(\{/.test(text));
  assert.ok(hosts.length > 0, 'no native view host found: the scan lost its target');
  for (const { file, text } of hosts) {
    assert.match(text, /useNativeViewsCovered\(\)/, `${file} ignores the app's covers`);
    assert.match(text, /useIslandUnderPopup\(\)/, `${file} ignores a popup island over it`);
  }
  const workspace = files.find(({ file }) => file === 'components/islands/island-workspace.tsx');
  assert.ok(workspace);
  assert.match(workspace.text, /IslandUnderPopupContext\.Provider value=\{underPopups\.has\(leaf\.id\)\}/);
});

test('a popup over a docked island covers it; one beside it does not', () => {
  const rects = {
    page: { x: 0, y: 0, width: 600, height: 800 },
    browser: { x: 608, y: 0, width: 600, height: 800 },
    terminal: { x: 120, y: 60, width: 860, height: 600 },
  };
  assert.deepEqual([...islandsUnderPopups(rects, new Map([['terminal', 20]]))].sort(), ['browser', 'page']);
  const aside = { ...rects, terminal: { x: 20, y: 60, width: 400, height: 300 } };
  assert.deepEqual([...islandsUnderPopups(aside, new Map([['terminal', 20]]))], ['page']);
});

test('a popup reaches past its border by its resize handles, no further', () => {
  const browser = { x: 600, y: 0, width: 400, height: 400 };
  const near = { browser, popup: { x: 0, y: 0, width: 600 - POPUP_REACH_PX + 1, height: 100 } };
  const far = { browser, popup: { x: 0, y: 0, width: 600 - POPUP_REACH_PX, height: 100 } };
  assert.ok(islandsUnderPopups(near, new Map([['popup', 20]])).has('browser'));
  assert.ok(!islandsUnderPopups(far, new Map([['popup', 20]])).has('browser'));
});

test('between popups only the one stacked above covers', () => {
  const rects = {
    browser: { x: 100, y: 100, width: 400, height: 400 },
    terminal: { x: 300, y: 300, width: 400, height: 400 },
  };
  // The browser popup focused, on top: live. The terminal focused: the browser goes under.
  assert.deepEqual([...islandsUnderPopups(rects, new Map([['terminal', 20], ['browser', 23]]))], ['terminal']);
  assert.deepEqual([...islandsUnderPopups(rects, new Map([['browser', 20], ['terminal', 23]]))], ['browser']);
});

test('a folded popup, absent from the painted rects, covers nothing', () => {
  const rects = { browser: { x: 0, y: 0, width: 400, height: 400 } };
  assert.equal(islandsUnderPopups(rects, new Map([['terminal', 20]])).size, 0);
});
