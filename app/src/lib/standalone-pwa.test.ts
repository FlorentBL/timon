/**
 * The manifest and icons of a standalone app added to a phone's home screen:
 * refused to an anonymous request before the daemon is asked, the app's own
 * name, id and scope, nothing private, and icons at the sizes a phone asks for.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { decodePng, encodePng } from './png-icon';
import { STANDALONE_PWA_FILES, standaloneHeadLinks, standaloneManifest, standalonePwaResponse } from './standalone-pwa';
import type { StandaloneAppSummary } from './standalone-app';

const ID = 'app_0123456789abcdef';
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"><rect width="256" height="256" fill="#123456"/></svg>';
const SVG_URL = `data:image/svg+xml;base64,${Buffer.from(SVG).toString('base64')}`;

function pngLogo(): string {
  const rgba = new Uint8Array(64 * 64 * 4).fill(200);
  return `data:image/png;base64,${encodePng({ width: 64, height: 64, rgba }).toString('base64')}`;
}

function app(logo: string | null): StandaloneAppSummary {
  return { id: ID, pluginId: '@acme/mail', name: 'My Mail', logo };
}

function listing(logo: string | null, extra: Record<string, unknown> = {}): Response {
  return Response.json({
    apps: [{ id: ID, pluginId: '@acme/mail', name: 'My Mail', logo, available: true, ownerUserId: 'user-secret', ...extra }],
    eligible: [],
  });
}

test('an anonymous request is refused before the daemon is asked', async () => {
  let asked = 0;
  for (const session of [undefined, null, '', '   ']) {
    const res = await standalonePwaResponse({
      id: ID, file: STANDALONE_PWA_FILES.manifest, session, loadApps: async () => { asked += 1; return listing(SVG_URL); },
    });
    assert.equal(res.status, 401);
    assert.deepEqual(await res.json(), { error: 'unauthenticated' });
  }
  assert.equal(asked, 0);
});

test('a session the daemon no longer knows is a 401, another account\'s app a 404', async () => {
  const expired = await standalonePwaResponse({
    id: ID, file: STANDALONE_PWA_FILES.manifest, session: 'old', loadApps: async () => new Response('{}', { status: 401 }),
  });
  assert.equal(expired.status, 401);
  const stranger = await standalonePwaResponse({
    id: ID, file: STANDALONE_PWA_FILES.manifest, session: 's', loadApps: async () => Response.json({ apps: [], eligible: [] }),
  });
  assert.equal(stranger.status, 404);
  const down = await standalonePwaResponse({
    id: ID, file: STANDALONE_PWA_FILES.manifest, session: 's', loadApps: async () => { throw new Error('ECONNREFUSED'); },
  });
  assert.equal(down.status, 502);
});

test('only an app id and a known file reach the daemon', async () => {
  let asked = 0;
  const load = async () => { asked += 1; return listing(SVG_URL); };
  assert.equal((await standalonePwaResponse({ id: '../etc', file: STANDALONE_PWA_FILES.manifest, session: 's', loadApps: load })).status, 404);
  assert.equal((await standalonePwaResponse({ id: ID, file: 'passwd', session: 's', loadApps: load })).status, 404);
  assert.equal(asked, 0);
});

test('the manifest is the app\'s own: its name, id, start and scope, and nothing private', async () => {
  const res = await standalonePwaResponse({ id: ID, file: STANDALONE_PWA_FILES.manifest, session: 's', loadApps: async () => listing(SVG_URL) });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') ?? '', /^application\/manifest\+json/);
  assert.match(res.headers.get('cache-control') ?? '', /private/);
  const text = await res.text();
  const manifest = JSON.parse(text) as Record<string, unknown>;
  assert.equal(manifest.id, `/standalone/${ID}`);
  assert.equal(manifest.start_url, `/standalone/${ID}`);
  assert.equal(manifest.scope, `/standalone/${ID}`);
  assert.equal(manifest.name, 'My Mail');
  assert.equal(manifest.short_name, 'My Mail');
  assert.equal(manifest.display, 'standalone');
  for (const secret of ['@acme/mail', 'user-secret', 'ownerUserId', 'pluginId', 'data:image']) {
    assert.ok(!text.includes(secret), `the manifest leaks ${secret}`);
  }
});

test('an SVG logo gives SVG icons; a PNG logo the 192, 512 and maskable PNGs', () => {
  const svgIcons = standaloneManifest(app(SVG_URL)).icons as { src: string; type: string; purpose: string }[];
  assert.deepEqual(svgIcons.map((i) => [i.type, i.purpose]), [['image/svg+xml', 'any'], ['image/svg+xml', 'maskable']]);
  const pngIcons = standaloneManifest(app(pngLogo())).icons as { src: string; sizes: string; purpose: string }[];
  assert.deepEqual(pngIcons.map((i) => [i.sizes, i.purpose]), [['192x192', 'any'], ['512x512', 'any'], ['192x192', 'maskable'], ['512x512', 'maskable']]);
  for (const icon of [...svgIcons, ...pngIcons]) assert.match(icon.src, new RegExp(`^/standalone/${ID}/pwa/logo[-a-z0-9]*\\.(png|svg)\\?v=[0-9a-f]{12}$`));
  // A new logo is a new address: a phone that kept the old icon fetches it again.
  assert.notEqual(pngIcons[0]!.src, (standaloneManifest(app(SVG_URL)).icons as { src: string }[])[0]!.src);
});

test('the PNG icons come out at their size', async () => {
  const sizes: [string, number][] = [
    [STANDALONE_PWA_FILES.png192, 192], [STANDALONE_PWA_FILES.png512, 512], [STANDALONE_PWA_FILES.maskable512, 512], [STANDALONE_PWA_FILES.apple, 180],
  ];
  for (const [file, size] of sizes) {
    const res = await standalonePwaResponse({ id: ID, file, session: 's', loadApps: async () => listing(pngLogo()) });
    assert.equal(res.status, 200, file);
    assert.equal(res.headers.get('content-type'), 'image/png');
    const image = decodePng(new Uint8Array(await res.arrayBuffer()));
    assert.equal(image.width, size, file);
    assert.equal(image.height, size, file);
  }
  // A PNG asked of an SVG logo does not exist.
  const none = await standalonePwaResponse({ id: ID, file: STANDALONE_PWA_FILES.png192, session: 's', loadApps: async () => listing(SVG_URL) });
  assert.equal(none.status, 404);
});

test('an SVG icon is served as a drawing that runs nothing', async () => {
  for (const file of [STANDALONE_PWA_FILES.svg, STANDALONE_PWA_FILES.maskableSvg]) {
    const res = await standalonePwaResponse({ id: ID, file, session: 's', loadApps: async () => listing(SVG_URL) });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/svg+xml');
    assert.match(res.headers.get('content-security-policy') ?? '', /default-src 'none'/);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  }
  const own = await standalonePwaResponse({ id: ID, file: STANDALONE_PWA_FILES.svg, session: 's', loadApps: async () => listing(SVG_URL) });
  assert.equal(await own.text(), SVG);
  const maskable = await (await standalonePwaResponse({ id: ID, file: STANDALONE_PWA_FILES.maskableSvg, session: 's', loadApps: async () => listing(SVG_URL) })).text();
  assert.match(maskable, /<rect width="512" height="512" fill="#ffffff"\/>/);
  assert.match(maskable, /<image x="51\.2" y="51\.2" width="409\.6" height="409\.6"/);
});

test('an app without a logo wears the initial badge', async () => {
  const res = await standalonePwaResponse({ id: ID, file: STANDALONE_PWA_FILES.svg, session: 's', loadApps: async () => listing(null) });
  assert.equal(res.status, 200);
  assert.match(await res.text(), />M<\/text><\/svg>$/);
});

test('the page names a PNG apple-touch-icon only for a PNG logo', () => {
  assert.equal(standaloneHeadLinks(app(SVG_URL), ID).apple, null);
  assert.equal(standaloneHeadLinks(null, ID).apple, null);
  assert.match(standaloneHeadLinks(app(pngLogo()), ID).apple ?? '', new RegExp(`^/standalone/${ID}/pwa/logo-apple-180\\.png\\?v=`));
  assert.equal(standaloneHeadLinks(app(SVG_URL), ID).manifest, `/standalone/${ID}/pwa/app.webmanifest`);
});
