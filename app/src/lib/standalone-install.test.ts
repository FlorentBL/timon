/**
 * "Install as app" without React: the copies of the daemon's rules for a name
 * and a logo, the reading of the list for one plugin, the initial badge, the
 * logo each choice sends, the launcher line, and the daemon calls.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import {
  BADGE_COLOURS, STANDALONE_APP_NAME_MAX_BYTES, STANDALONE_LOGO_MAX_BYTES, badgeColour, badgeLogo, installOutcomeProblem, launcherLine, logoChoiceBody,
  logoChoiceImage, readLogoBytes, readLogoDrafts, readLogoFile, readStandaloneInstallView, standaloneApi, standaloneDesktop,
  standaloneNameProblem, standalonePrimary, LOGO_DRAFT_STYLES,
} from './standalone-install';

const ID = 'app_0123456789abcdef';
const SVG_URL = 'data:image/svg+xml;base64,PHN2Zy8+';
const decode = (url: string) => Buffer.from(url.split(',')[1] ?? '', 'base64').toString('utf8');

function png(width: number, height: number): Uint8Array {
  const out = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(out, 0);
  out.writeUInt32BE(13, 8);
  out.write('IHDR', 12, 'latin1');
  out.writeUInt32BE(width, 16);
  out.writeUInt32BE(height, 20);
  return new Uint8Array(out);
}

const text = (s: string) => new TextEncoder().encode(s);

test('the copies of the daemon\'s rules are the daemon\'s', () => {
  const format = readFileSync(join(process.cwd(), '../orchestrator/src/standalone-apps/format.ts'), 'utf8');
  const logo = readFileSync(join(process.cwd(), '../orchestrator/src/standalone-apps/logo.ts'), 'utf8');
  const drafts = readFileSync(join(process.cwd(), '../orchestrator/src/standalone-apps/logo-drafts.ts'), 'utf8');
  const mine = readFileSync(join(process.cwd(), 'src/lib/standalone-install.ts'), 'utf8');
  for (const constant of ['WINDOWS_RESERVED_RE', 'FORBIDDEN_NAME_CHARS_RE', 'UNSAFE_NAME_CHARS_RE']) {
    const line = (source: string) => new RegExp(`const ${constant} = (.+);`).exec(source)?.[1];
    assert.ok(line(format), constant);
    assert.equal(line(mine), line(format), `${constant} moved: copy it here`);
  }
  assert.ok(format.includes('export const STANDALONE_APP_NAME_MAX = 64;'));
  assert.ok(format.includes(`export const STANDALONE_APP_NAME_MAX_BYTES = ${STANDALONE_APP_NAME_MAX_BYTES};`), 'the byte bound moved');
  assert.ok(logo.includes('STANDALONE_LOGO_MAX_BYTES = 256 * 1024;'));
  assert.equal(STANDALONE_LOGO_MAX_BYTES, 256 * 1024);
  assert.ok(logo.includes('const PNG_SIDE = Object.freeze({ min: 16, max: 2048 });'));
  assert.ok(drafts.includes("['flat', 'outline', 'gradient', 'monogram'] as const"));
  assert.deepEqual([...LOGO_DRAFT_STYLES], ['flat', 'outline', 'gradient', 'monogram']);
  const icons = readFileSync(join(process.cwd(), '../desktop/src/app-icons.ts'), 'utf8');
  assert.ok(icons.includes(`Object.freeze(${JSON.stringify([...BADGE_COLOURS]).replaceAll('"', "'").replaceAll(',', ', ')})`), 'the badge colours moved');
});

test('a name is refused for what the three systems refuse, and for another app\'s name', () => {
  const cases: [string, string | null][] = [
    // french-ok: an accented letter counts as one character of the 64
    ['Acme Mail', null], ['', 'empty'], ['x'.repeat(65), 'too_long'], ['é'.repeat(64), null],
    ['a\u0007b', 'control'], ['a‮b', 'control'], ['a/b', 'forbidden_char'], ['a:b', 'forbidden_char'],
    [' Mail', 'edge'], ['Mail.', 'edge'], ['CON', 'reserved'], ['nul.txt', 'reserved'], ['COM1', 'reserved'],
    ['a\u061cb', 'control'], ['a\u2028b', 'control'], ['a\ufeffb', 'control'], ['a\ud83db', 'control'],
    ['\u{1f4ec}'.repeat(60), null], ['\u{1f4ec}'.repeat(61), 'too_long_bytes'], ['\u65e5'.repeat(64), null],
  ];
  for (const [name, problem] of cases) assert.equal(standaloneNameProblem(name), problem, JSON.stringify(name));
  assert.equal(standaloneNameProblem('my mail', ['Notes', 'My Mail']), 'taken');
  assert.equal(standaloneNameProblem('My Mail 2', ['My Mail']), null);
});

test('the list is read for one plugin: its offer, its app, the names of the other apps', () => {
  const body = {
    eligible: [{ pluginId: 'acme-mail', label: 'Mail', defaultName: 'Acme Mail', icon: SVG_URL }, { pluginId: 'other', defaultName: 'Other', icon: 'https://x/y.png' }],
    apps: [
      { id: ID, pluginId: 'acme-mail', name: 'My Mail', logo: 'javascript:alert(1)', available: true },
      { id: 'app_ffffffffffffffff', pluginId: 'notes', name: 'Notes', logo: null, available: false },
      { id: 'bad', pluginId: 'x', name: 'Bad' },
    ],
  };
  const view = readStandaloneInstallView(body, 'acme-mail');
  assert.deepEqual(view.eligible, { pluginId: 'acme-mail', label: 'Mail', defaultName: 'Acme Mail', icon: SVG_URL });
  assert.deepEqual(view.app, { id: ID, pluginId: 'acme-mail', name: 'My Mail', logo: null, available: true });
  assert.deepEqual(view.takenNames, ['Notes']);
  assert.equal(readStandaloneInstallView(body, 'other').eligible?.icon, null, 'only a data: logo is shown');
  assert.deepEqual(readStandaloneInstallView(null, 'acme-mail'), { eligible: null, app: null, takenNames: [] });
});

test('an imported logo is typed by its content and bounded', async () => {
  const okPng = readLogoBytes(png(128, 128));
  assert.equal(okPng.ok && okPng.type, 'png');
  assert.ok(okPng.ok && okPng.dataUrl.startsWith('data:image/png;base64,'));
  assert.deepEqual(readLogoBytes(png(8, 8)), { ok: false, problem: 'png_size' });
  assert.deepEqual(readLogoBytes(png(4096, 64)), { ok: false, problem: 'png_size' });
  const okSvg = readLogoBytes(text('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect width="8" height="8" fill="url(#g)"/></svg>'));
  assert.equal(okSvg.ok && okSvg.type, 'svg');
  for (const refused of [
    '<svg><script>alert(1)</script></svg>', '<svg onload="x()"/>', '<svg><image href="https://x/y.png"/></svg>',
    '<svg><rect fill="url(https://x)"/></svg>', '<!DOCTYPE svg><svg/>', '<svg><foreignObject/></svg>', '<svg><style>@import "x";</style></svg>',
    '<svg><set attributeName="href" to="https://x/y.svg"/></svg>', '<svg><rect style="fill: -webkit-image-set(\'https://x\' 1x)"/></svg>',
  ]) assert.deepEqual(readLogoBytes(text(refused)), { ok: false, problem: refused.startsWith('<!DOCTYPE') ? 'not_image' : 'svg_refused' }, refused);
  assert.deepEqual(readLogoBytes(text('GIF89a')), { ok: false, problem: 'not_image' });
  assert.deepEqual(readLogoBytes(text('<html><svg/></html>')), { ok: false, problem: 'not_image' });
  assert.deepEqual(readLogoBytes(new Uint8Array([0xff, 0xfe, 0x3c])), { ok: false, problem: 'not_image' });
  assert.deepEqual(readLogoBytes(new Uint8Array()), { ok: false, problem: 'empty' });
  let read = false;
  const big = await readLogoFile({ size: STANDALONE_LOGO_MAX_BYTES + 1, arrayBuffer: async () => { read = true; return new ArrayBuffer(0); } });
  assert.deepEqual(big, { ok: false, problem: 'too_large' });
  assert.equal(read, false, 'a file too large is never read');
});

test('the badge is the desktop\'s: a coloured disc, the escaped initial, a colour stable for its seed', () => {
  const svg = decode(badgeLogo('élan', 'acme-mail')); // french-ok: an accented initial is upper-cased whole
  assert.match(svg, /<circle cx="512" cy="512" r="448" fill="#[0-9a-f]{6}"\/>/);
  assert.match(svg, />É<\/text><\/svg>$/); // french-ok: the accented initial, upper-cased
  assert.match(decode(badgeLogo('<b>', 'x')), />&lt;<\/text>/);
  assert.equal(badgeColour('acme-mail'), badgeColour('acme-mail'));
  assert.ok(BADGE_COLOURS.includes(badgeColour(ID)));
  assert.equal(readLogoBytes(text(svg)).ok, true, 'the badge passes the checks it will meet');
});

test('each logo choice shows its image and sends what the daemon expects', () => {
  const app = { id: ID, pluginId: 'acme-mail', name: 'My Mail', logo: SVG_URL, available: true };
  const ctx = { name: 'My Mail', seed: ID, app, pluginIcon: null };
  assert.equal(logoChoiceImage({ kind: 'current' }, ctx), SVG_URL);
  assert.equal(logoChoiceImage({ kind: 'plugin' }, ctx), null);
  assert.equal(logoChoiceImage({ kind: 'generated', dataUrl: '' }, ctx), null, 'no draft yet: no broken image');
  assert.match(logoChoiceImage({ kind: 'badge' }, ctx) ?? '', /^data:image\/svg\+xml;base64,/);
  assert.equal(logoChoiceBody({ kind: 'current' }, 'X', ID), undefined);
  assert.equal(logoChoiceBody({ kind: 'plugin' }, 'X', ID), null);
  assert.equal(logoChoiceBody({ kind: 'upload', dataUrl: SVG_URL }, 'X', ID), SVG_URL);
  assert.equal(logoChoiceBody({ kind: 'badge' }, 'X', ID), badgeLogo('X', ID));
});

test('drafts are kept only as logo addresses', () => {
  assert.deepEqual(readLogoDrafts({ drafts: [SVG_URL, 'https://x/y.svg', 7, SVG_URL, SVG_URL, SVG_URL] }), [SVG_URL, SVG_URL, SVG_URL]);
  assert.deepEqual(readLogoDrafts(null), []);
});

test('the launcher line follows the desktop, the system and the app', () => {
  const app = { id: ID, pluginId: 'p', name: 'N', logo: null, available: true };
  const on = (installed: boolean, launcherMissing = false) => ({ supported: true as const, installed, launcherMissing, desktopShortcut: false, windowOpen: false });
  assert.equal(launcherLine(false, null, app), 'browser');
  assert.equal(launcherLine(false, null, app, true), 'mobile', 'a phone goes to the home screen, never to a desktop launcher');
  assert.equal(launcherLine(true, on(true), app, true), 'installed', 'the desktop wins: a phone has no desktop bridge');
  assert.equal(launcherLine(true, { supported: false, windowOpen: false }, app), 'unsupported');
  assert.equal(launcherLine(true, on(false), null), 'none');
  assert.equal(launcherLine(true, on(true), null), 'none', 'a launcher without an app of this account is not shown as installed');
  assert.equal(launcherLine(true, on(true), app), 'installed');
  assert.equal(launcherLine(true, on(true, true), app), 'missing');
  assert.equal(installOutcomeProblem({ status: 'installed', iconSource: 'logo' }), null);
  assert.equal(installOutcomeProblem({ status: 'failed', code: 'launcher_conflict' }), 'pluginsPage.standalone.error.conflict');
  assert.equal(installOutcomeProblem({ status: 'failed', code: null }), 'pluginsPage.standalone.error.failed');
  assert.equal(installOutcomeProblem({ status: 'unknown_app' }), 'pluginsPage.standalone.error.unknownApp');
});

test('one main action: install, install on this computer, then open', () => {
  const app = { id: ID, pluginId: 'p', name: 'N', logo: null, available: true };
  assert.equal(standalonePrimary('none', null), 'install');
  assert.equal(standalonePrimary('browser', null), 'install', 'a browser records the app');
  assert.equal(standalonePrimary('none', app), 'installHere', 'the account has it, this computer does not');
  for (const line of ['installed', 'missing', 'unsupported', 'browser'] as const) assert.equal(standalonePrimary(line, app), 'open', line);
});

test('no desktop bridge in a browser; the calls name the proxy routes', async () => {
  assert.equal(standaloneDesktop(), null);
  const calls: { url: string; init?: RequestInit }[] = [];
  const fake = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return url.endsWith(ID) && init?.method === 'DELETE' ? new Response(null, { status: 204 }) : Response.json({ code: 'standalone_app_name_taken' }, { status: 409 });
  }) as unknown as typeof fetch;
  assert.deepEqual(await standaloneApi.remove(ID, fake), { ok: true, body: null });
  const refused = await standaloneApi.create({ pluginId: 'p', name: 'N' }, fake);
  assert.deepEqual(refused, { ok: false, status: 409, body: { code: 'standalone_app_name_taken' } });
  await standaloneApi.update(ID, { name: 'M' }, fake);
  await standaloneApi.logoDrafts({ pluginId: 'p', style: 'flat' }, fake);
  assert.deepEqual(calls.map((c) => `${c.init?.method} ${c.url}`), [
    `DELETE /api/ui/standalone-apps/${ID}`, 'POST /api/ui/standalone-apps', `PATCH /api/ui/standalone-apps/${ID}`, 'POST /api/ui/standalone-apps/logo-drafts',
  ]);
  const down = await standaloneApi.list((async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch);
  assert.deepEqual(down, { ok: false, status: 0, body: { error: 'daemon_unreachable' } });
});
