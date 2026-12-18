import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { windowBandPx, withWindowBand } from './window-band';

type Globals = { document?: unknown; getComputedStyle?: unknown };
const g = globalThis as unknown as Globals;

/** A document whose root resolves the band variable and the root font size the way a browser does. */
function page(band: string, fontSize = '16px') {
  const root = {};
  g.document = { documentElement: root };
  g.getComputedStyle = (element: unknown) => {
    assert.equal(element, root);
    return { fontSize, getPropertyValue: (name: string) => (name === '--timon-window-band-h' ? band : '') };
  };
}

test.afterEach(() => {
  delete g.document;
  delete g.getComputedStyle;
});

test('the band is read in pixels, from rem or px', () => {
  page('3rem');
  assert.equal(windowBandPx(), 48);
  page(' 3rem ', '20px');
  assert.equal(windowBandPx(), 60);
  page('48px');
  assert.equal(windowBandPx(), 48);
});

test('no band outside a frameless desktop window or without a document', () => {
  assert.equal(windowBandPx(), 0);
  page('0px');
  assert.equal(windowBandPx(), 0);
  page('');
  assert.equal(windowBandPx(), 0);
});

test('a floating surface keeps clear of the band on top and nowhere else', () => {
  assert.equal(withWindowBand(undefined, 0), undefined);
  assert.equal(withWindowBand(8, 0), 8);
  assert.deepEqual(withWindowBand(undefined, 48), { top: 48 });
  assert.deepEqual(withWindowBand(8, 48), { top: 48, right: 8, bottom: 8, left: 8 });
  assert.deepEqual(withWindowBand({ bottom: 12 }, 48), { bottom: 12, top: 48 });
  // A caller that already keeps more room than the band keeps it.
  assert.deepEqual(withWindowBand(64, 48), { top: 64, right: 64, bottom: 64, left: 64 });
  assert.deepEqual(withWindowBand({ top: 100 }, 48), { top: 100 });
});

test('the shared menus, selects and tooltips, and the full-window graphs, go through the band', () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
  for (const file of ['../components/ui/dropdown-menu.tsx', '../components/ui/select.tsx', '../components/ui/tooltip.tsx']) {
    assert.match(read(file), /collisionPadding=\{withWindowBand\(collisionPadding\)\}/, `${file} keeps clear of the window's buttons`);
  }
  assert.match(read('../components/series-graph-dialog.tsx'), /<header className="[^"]*pl-\[calc\(1rem\+var\(--timon-window-lights-w,0px\)\)\]/, 'the series graph header clears the traffic lights');
  assert.match(read('../plugins-client/vault/cockpit-vault-graph-tile.tsx'), /<header className="[^"]*pl-\[var\(--timon-window-lights-w,0px\)\]/, 'the vault graph header clears the traffic lights');
});
