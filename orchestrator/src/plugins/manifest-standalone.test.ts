/**
 * The `standalone` block of a page (API 30): what gets through, what is
 * refused and with which message. The block is strict, the route relative,
 * the name a file name on the three systems, the icon a file of the package.
 */
// Isolates TIMON_HOME BEFORE any module that touches TIMON state (see test-home.ts).
import '../test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BRAND } from '../brand.js';
import { readManifest, STANDALONE_API_VERSION } from './manifest.js';
import { STANDALONE_ICON_MAX_BYTES, standaloneIconProblem } from './loader.js';

const BLOCK = { defaultName: 'Acme Mail', icon: 'app-icon.svg' };

function pkg(manifest: Record<string, unknown>): Record<string, unknown> {
  return {
    name: 'acme-mail',
    version: '1.0.0',
    [BRAND.manifestKey]: {
      id: 'acme-mail', apiVersion: STANDALONE_API_VERSION, kind: 'page', route: '/acme-mail', client: { slots: ['page'] },
      ...manifest,
    },
  };
}

function refusal(standalone: unknown, extra: Record<string, unknown> = {}): string {
  const res = readManifest(pkg({ standalone, ...extra }));
  assert.equal(res.ok, false, `expected a refusal for ${JSON.stringify(standalone)}`);
  return res.ok ? '' : res.message;
}

test('a minimal block is accepted, with its defaults written out', () => {
  const res = readManifest(pkg({ standalone: BLOCK }));
  assert.ok(res.ok, res.ok ? '' : res.message);
  assert.deepEqual(res.manifest.standalone, { enabled: true, route: '', defaultName: 'Acme Mail', icon: 'app-icon.svg', permissions: [] });
});

test('a full block is read as written', () => {
  const standalone = {
    enabled: false, route: 'inbox/unread', defaultName: `Inbox ${String.fromCodePoint(0xe9)}`, icon: 'assets/app.png',
    minSize: { width: 480, height: 360 }, permissions: ['notifications', 'badge', 'tray', 'alwaysOnTop'],
  };
  const res = readManifest(pkg({ standalone }));
  assert.ok(res.ok, res.ok ? '' : res.message);
  assert.deepEqual(res.manifest.standalone, standalone);
});

test('a manifest without the block is unchanged', () => {
  const res = readManifest(pkg({}));
  assert.ok(res.ok, res.ok ? '' : res.message);
  assert.equal(res.manifest.standalone, undefined);
});

test('the route is relative: no host, scheme, backslash, traversal, query, space or control character', () => {
  for (const route of [
    '/inbox', '//evil.example', '/\\evil.example', '\\\\evil.example', 'https://evil.example', 'javascript:alert(1)',
    '../inbox', './inbox', 'inbox/../admin', 'inbox/', 'inbox//x', 'in box', ' inbox', 'inbox\n', 'inbox\u0000',
    'inbox?x=1', 'inbox#top', 'in%2fbox', 'Inbox', 'a/b/c/d/e/f/g', '-inbox', 'inbox\\x',
  ]) {
    assert.match(refusal({ ...BLOCK, route }), /standalone\.route/, `route ${JSON.stringify(route)}`);
  }
});

test('a route of lowercase segments, or none, is accepted', () => {
  for (const route of ['', 'inbox', 'inbox/unread', 'a-1/b-2/c/d/e/f']) {
    const res = readManifest(pkg({ standalone: { ...BLOCK, route } }));
    assert.ok(res.ok, res.ok ? '' : `${route}: ${res.message}`);
  }
});

test('unknown keys are refused, in the block and in minSize', () => {
  assert.match(refusal({ ...BLOCK, url: 'https://evil.example' }), /standalone/);
  assert.match(refusal({ ...BLOCK, minSize: { width: 400, height: 300, depth: 1 } }), /standalone\.minSize/);
});

test('the default name must be a file name on Windows, macOS and Linux', () => {
  for (const defaultName of [
    '', ' Mail', 'Mail ', 'Mail.', '.mail', 'a/b', 'a\\b', 'a:b', 'a*b', 'a?b', 'a"b', 'a<b', 'a>b', 'a|b',
    'CON', 'nul', 'Com1', 'LPT9.txt', 'aux.log', 'Mail\u0007', 'Mail\u202e', 'x'.repeat(65),
  ]) {
    assert.match(refusal({ ...BLOCK, defaultName }), /standalone\.defaultName/, `name ${JSON.stringify(defaultName)}`);
  }
  for (const defaultName of ['Mail', 'Courrier de Paul', 'CONsole', 'Mail 2', 'x'.repeat(64), '日本語のメール']) {
    const res = readManifest(pkg({ standalone: { ...BLOCK, defaultName } }));
    assert.ok(res.ok, res.ok ? '' : `${defaultName}: ${res.message}`);
  }
});

test('the icon is an SVG or PNG of the package, never a URL or a path out of it', () => {
  for (const icon of ['https://evil.example/a.png', '/etc/a.png', '../a.svg', 'a.jpg', 'a.svg.exe', 'C:\\a.png', 'a b.png']) {
    assert.match(refusal({ ...BLOCK, icon }), /standalone\.icon/, `icon ${icon}`);
  }
});

test('minSize is bounded and whole, permissions known and unique', () => {
  assert.match(refusal({ ...BLOCK, minSize: { width: 100, height: 300 } }), /standalone\.minSize\.width/);
  assert.match(refusal({ ...BLOCK, minSize: { width: 400, height: 9000 } }), /standalone\.minSize\.height/);
  assert.match(refusal({ ...BLOCK, minSize: { width: 400.5, height: 300 } }), /standalone\.minSize\.width/);
  assert.match(refusal({ ...BLOCK, permissions: ['camera'] }), /standalone\.permissions/);
  assert.match(refusal({ ...BLOCK, permissions: ['badge', 'badge'] }), /duplicate `standalone\.permissions`/);
});

test('the block needs a page and API 30', () => {
  assert.match(refusal(BLOCK, { kind: 'widget', route: undefined, client: { slots: ['cockpit.widget'] } }), /read only for `kind: page`/);
  assert.match(refusal(BLOCK, { apiVersion: STANDALONE_API_VERSION - 1 }), /needs `apiVersion: 30`/);
});

test('the icon must be a bounded file of the package once links are resolved', () => {
  const root = mkdtempSync(join(tmpdir(), 'timon-standalone-icon-'));
  const dir = join(root, 'pkg');
  mkdirSync(dir);
  const manifest = { standalone: { ...BLOCK, enabled: true, route: '', permissions: [] } };
  assert.match(standaloneIconProblem(dir, manifest) ?? '', /not a file of the package/);
  writeFileSync(join(dir, 'app-icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  assert.equal(standaloneIconProblem(dir, manifest), null);
  writeFileSync(join(root, 'outside.svg'), '<svg/>');
  const linked = { standalone: { ...manifest.standalone, icon: 'linked.svg' } };
  try {
    symlinkSync(join(root, 'outside.svg'), join(dir, 'linked.svg'));
    assert.match(standaloneIconProblem(dir, linked) ?? '', /not a file of the package/);
  } catch (err) {
    // portability: a Windows account without the right to create links cannot set this case up.
    if ((err as NodeJS.ErrnoException).code !== 'EPERM') throw err;
  }
  writeFileSync(join(dir, 'big.png'), Buffer.alloc(STANDALONE_ICON_MAX_BYTES + 1));
  assert.match(standaloneIconProblem(dir, { standalone: { ...manifest.standalone, icon: 'big.png' } }) ?? '', /larger than/);
  assert.equal(standaloneIconProblem(dir, {}), null);
});
