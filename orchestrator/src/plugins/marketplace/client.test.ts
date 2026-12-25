/**
 * The catalog client: address rule, caps, schemas, redirects, and the offline
 * guard that stops a request before it leaves. The pages cache is tested here
 * too: it stores what the client validated and validates it again on read.
 */
import '../../test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixtureText } from '../../../tests/helpers/marketplace-documents.js';

const { CatalogError, MarketplaceClient, catalogBaseUrl, MAX_PAGE_BYTES } = await import('./client.js');
const { MarketplacePageCache, pageFileName, PAGES_DIRNAME } = await import('./pages.js');

type Call = { url: string; init: RequestInit };

const PLUGIN_PAGE = {
  id: 'crypto-ticker',
  publisher: { handle: 'acme', displayName: 'Acme', verified: true },
  trust: 'verified',
  label: 'Crypto ticker',
  description: 'Prices in the chat.',
  icon: 'https://cdn.timon-ai.com/i/crypto-ticker.png',
  categories: ['finance'],
  keywords: ['crypto'],
  homepage: 'javascript:alert(1)',
  repository: 'https://github.com/acme/crypto-ticker',
  support: null,
  license: 'MIT',
  latest: { stable: '1.0.0', beta: null },
  permissions: ['http:outbound'],
  installs: 12,
  addedLater: { ignored: true },
};

function json(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' }, ...init });
}

function client(responder: (call: Call) => Response | Promise<Response>, opts: { allowed?: () => boolean; base?: string } = {}) {
  const calls: Call[] = [];
  const instance = new MarketplaceClient({
    baseUrl: () => opts.base ?? 'https://catalog.example.com',
    allowed: opts.allowed ?? (() => true),
    fetch: async (url, init) => {
      const call = { url, init };
      calls.push(call);
      return responder(call);
    },
  });
  return { instance, calls };
}

async function rejection(promise: Promise<unknown>): Promise<InstanceType<typeof CatalogError>> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof CatalogError, `expected a CatalogError, got ${String(error)}`);
    return error;
  }
  assert.fail('expected a rejection');
}

test('the catalog address: https or the loopback, no credentials, query nor fragment', () => {
  assert.equal(catalogBaseUrl('https://timon-ai.com'), 'https://timon-ai.com');
  assert.equal(catalogBaseUrl(' https://catalog.example.com/market/ '), 'https://catalog.example.com/market');
  assert.equal(catalogBaseUrl('http://127.0.0.1:8787'), 'http://127.0.0.1:8787');
  assert.equal(catalogBaseUrl('http://catalog.example.com'), null);
  assert.equal(catalogBaseUrl('https://user:pass@catalog.example.com'), null);
  assert.equal(catalogBaseUrl('https://catalog.example.com/?token=x'), null);
  assert.equal(catalogBaseUrl('ftp://catalog.example.com'), null);
  assert.equal(catalogBaseUrl(''), null);
});

test('offline: the client throws before any request', async () => {
  const { instance, calls } = client(() => json(PLUGIN_PAGE), { allowed: () => false });
  assert.equal((await rejection(instance.document('catalog-index'))).code, 'offline');
  assert.equal((await rejection(instance.plugin('crypto-ticker'))).code, 'offline');
  assert.equal(calls.length, 0);
});

test('an unusable address is refused before any request', async () => {
  const { instance, calls } = client(() => json(PLUGIN_PAGE), { base: 'http://catalog.example.com' });
  assert.equal((await rejection(instance.plugin('crypto-ticker'))).code, 'bad_address');
  assert.equal(calls.length, 0);
});

test('a signed document comes back verbatim, requested with nothing of the install', async () => {
  const text = fixtureText('catalog-index.json');
  const { instance, calls } = client(() => new Response(text));
  assert.equal(await instance.document('catalog-index'), text);
  const [call] = calls;
  assert.equal(call?.url, 'https://catalog.example.com/api/v1/catalog/index.json');
  assert.equal(call?.init.credentials, 'omit');
  assert.equal(call?.init.redirect, 'manual');
  const headers = new Headers(call?.init.headers);
  assert.equal(headers.get('cookie'), null);
  assert.equal(headers.get('authorization'), null);
  assert.equal(headers.get('user-agent'), 'Timon-Catalog');
});

test('a plugin page is validated: unknown fields dropped, a bad link reads as none', async () => {
  const { instance, calls } = client(() => json(PLUGIN_PAGE));
  const page = await instance.plugin('crypto-ticker');
  assert.equal(calls[0]?.url, 'https://catalog.example.com/api/v1/plugins/crypto-ticker');
  assert.equal(page.label, 'Crypto ticker');
  assert.equal(page.homepage, null, 'javascript: never reaches the interface');
  assert.equal(page.support, null);
  assert.equal(page.repository, 'https://github.com/acme/crypto-ticker');
  assert.equal('addedLater' in page, false);
});

test('a page the site accepts is read: no description, names at the site\'s length limits', async () => {
  const name = 'n'.repeat(100);
  const { instance } = client(() => json({
    ...PLUGIN_PAGE, description: null, label: name, license: name, publisher: { handle: 'acme', displayName: name },
  }));
  const page = await instance.plugin('crypto-ticker');
  assert.equal(page.description, '');
  assert.equal(page.label, name);
  assert.equal(page.publisher.displayName, name);
});

test('a response out of schema is refused', async () => {
  const { instance } = client(() => json({ ...PLUGIN_PAGE, trust: 'gold' }));
  const error = await rejection(instance.plugin('crypto-ticker'));
  assert.equal(error.code, 'invalid_response');
  assert.match(error.message, /trust/);
});

test('not JSON, or a page for another id, is refused', async () => {
  assert.equal((await rejection(client(() => new Response('<html>')).instance.plugin('crypto-ticker'))).code, 'invalid_response');
  assert.equal((await rejection(client(() => json({ ...PLUGIN_PAGE, id: 'other-plugin' })).instance.plugin('crypto-ticker'))).code, 'invalid_response');
  const readme = client(() => json({ version: '2.0.0', html: '<p>hi</p>' }));
  assert.equal((await rejection(readme.instance.readme('crypto-ticker', '1.0.0'))).code, 'invalid_response');
  assert.equal(readme.calls[0]?.url, 'https://catalog.example.com/api/v1/plugins/crypto-ticker/readme?v=1.0.0');
});

test('a malformed id or version never becomes a request', async () => {
  const { instance, calls } = client(() => json(PLUGIN_PAGE));
  assert.equal((await rejection(instance.plugin('../admin'))).code, 'not_found');
  assert.equal((await rejection(instance.readme('crypto-ticker', '1.0.0&x=1'))).code, 'not_found');
  assert.equal((await rejection(instance.publisher('A B'))).code, 'not_found');
  assert.equal(calls.length, 0);
});

test('size: a declared or streamed body past the cap is cut', async () => {
  const declared = client(() => new Response('{}', { headers: { 'content-length': String(MAX_PAGE_BYTES + 1) } }));
  assert.equal((await rejection(declared.instance.plugin('crypto-ticker'))).code, 'too_large');
  const streamed = client(() => new Response(new ReadableStream({
    pull(controller) { controller.enqueue(new Uint8Array(256 * 1024)); },
  })));
  assert.equal((await rejection(streamed.instance.plugin('crypto-ticker'))).code, 'too_large');
});

test('404 is not_found, other statuses and network failures are failures', async () => {
  assert.equal((await rejection(client(() => new Response('', { status: 404 })).instance.plugin('crypto-ticker'))).code, 'not_found');
  const failed = await rejection(client(() => new Response('', { status: 503 })).instance.plugin('crypto-ticker'));
  assert.equal(failed.code, 'http_status');
  assert.equal(failed.status, 503);
  assert.equal((await rejection(client(() => { throw new TypeError('fetch failed'); }).instance.plugin('crypto-ticker'))).code, 'network');
});

test('a request past its deadline times out', async () => {
  const slow = new MarketplaceClient({
    baseUrl: () => 'https://catalog.example.com',
    allowed: () => true,
    timeoutMs: 20,
    fetch: (_url, init) => new Promise((_resolve, reject) => {
      // `AbortSignal.timeout` does not hold the event loop: this timer does, as a pending socket would.
      const socket = setTimeout(() => undefined, 5_000);
      init.signal?.addEventListener('abort', () => {
        clearTimeout(socket);
        reject(new DOMException('aborted', 'AbortError'));
      });
    }),
  });
  assert.equal((await rejection(slow.plugin('crypto-ticker'))).code, 'timeout');
});

test('redirects: https followed, anything else refused unread', async () => {
  const followed = client(({ url }) => (url.includes('cdn')
    ? json(PLUGIN_PAGE)
    : new Response(null, { status: 302, headers: { location: 'https://cdn.example.com/p/crypto-ticker' } })));
  assert.equal((await followed.instance.plugin('crypto-ticker')).id, 'crypto-ticker');
  assert.deepEqual(followed.calls.map((call) => call.url), [
    'https://catalog.example.com/api/v1/plugins/crypto-ticker',
    'https://cdn.example.com/p/crypto-ticker',
  ]);
  const downgraded = client(() => new Response(null, { status: 301, headers: { location: 'http://evil.example.com/' } }));
  const error = await rejection(downgraded.instance.plugin('crypto-ticker'));
  assert.equal(error.code, 'redirect');
  assert.equal(downgraded.calls.length, 1);
  assert.doesNotMatch(error.message, /evil/);
  const looping = client(() => new Response(null, { status: 302, headers: { location: '/again' } }));
  assert.equal((await rejection(looping.instance.plugin('crypto-ticker'))).code, 'redirect');
});

test('an archive: bytes as served, capped at the announced size, redirects under the same rule', async () => {
  const bytes = Buffer.from([0x1f, 0x8b, 1, 2, 3, 4]);
  const served = client(({ url }) => (url.includes('r2')
    ? new Response(bytes, { headers: { 'content-type': 'application/octet-stream' } })
    : new Response(null, { status: 302, headers: { location: 'https://r2.example.com/a/kanban-stats-1.0.0.tgz?sig=secret' } })));
  assert.deepEqual(await served.instance.archive('https://cdn.example.com/a/kanban-stats-1.0.0.tgz', bytes.length), bytes);
  assert.equal(served.calls.length, 2);
  assert.equal(new Headers(served.calls[0]?.init.headers).get('accept'), 'application/octet-stream');
  assert.equal(served.calls[0]?.init.credentials, 'omit');

  const tooLarge = await rejection(served.instance.archive('https://cdn.example.com/a/kanban-stats-1.0.0.tgz', bytes.length - 1));
  assert.equal(tooLarge.code, 'too_large');
  assert.doesNotMatch(tooLarge.message, /secret|example/);

  const refused = client(() => new Response(bytes));
  assert.equal((await rejection(refused.instance.archive('http://cdn.example.com/a.tgz', 100))).code, 'bad_address');
  assert.equal((await rejection(refused.instance.archive('https://user:pw@cdn.example.com/a.tgz', 100))).code, 'bad_address');
  assert.equal((await rejection(refused.instance.archive('not a url', 100))).code, 'bad_address');
  assert.equal(refused.calls.length, 0);

  const off = client(() => new Response(bytes), { allowed: () => false });
  assert.equal((await rejection(off.instance.archive('https://cdn.example.com/a.tgz', 100))).code, 'offline');
  assert.equal(off.calls.length, 0);
});

test('versions and publisher pages are validated too', async () => {
  const versions = await client(() => json({ versions: [{
    version: '1.0.0', channel: 'stable', publishedAt: '2026-12-11T00:00:00Z', apiVersion: 29,
    engines: { node: '>=22' }, permissions: [], size: 1024, yanked: false, releaseNotes: null,
  }] })).instance.versions('crypto-ticker');
  assert.equal(versions.versions[0]?.yanked, null);
  const publisher = await client(() => json({
    handle: 'acme', displayName: 'Acme', kind: 'organisation', bio: null, website: 'https://acme.example', verified: true,
    plugins: ['crypto-ticker'], installs: 3, email: 'never@acme.example',
  })).instance.publisher('acme');
  assert.equal('email' in publisher, false);
  assert.equal((await rejection(client(() => json({ handle: 'acme', displayName: 'Acme', plugins: ['Bad Id'] })).instance.publisher('acme'))).code, 'invalid_response');
});

test('pages cache: a validated page is read back offline, an altered one ignored', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'timon-marketplace-pages-'));
  const cache = new MarketplacePageCache(dir);
  const page = await client(() => json(PLUGIN_PAGE)).instance.plugin('crypto-ticker');
  assert.equal(cache.read({ kind: 'plugin', id: 'crypto-ticker' }), null);
  assert.equal(cache.write({ kind: 'plugin', id: 'crypto-ticker' }, page, new Date('2026-12-11T10:00:00Z')), true);
  assert.deepEqual(cache.read({ kind: 'plugin', id: 'crypto-ticker' }), { page, fetchedAt: '2026-12-11T10:00:00.000Z' });
  assert.deepEqual(readdirSync(join(dir, PAGES_DIRNAME)).filter((name) => name.endsWith('.tmp')), []);

  writeFileSync(join(dir, PAGES_DIRNAME, 'plugin-crypto-ticker.json'), JSON.stringify({ fetchedAt: '2026-12-11T10:00:00Z', page: { ...page, trust: 'gold' } }));
  assert.equal(cache.read({ kind: 'plugin', id: 'crypto-ticker' }), null);

  cache.forget({ kind: 'plugin', id: 'crypto-ticker' });
  assert.equal(cache.read({ kind: 'plugin', id: 'crypto-ticker' }), null);
});

test('pages cache: a name is built only from a valid id', () => {
  assert.equal(pageFileName({ kind: 'readme', id: 'crypto-ticker', version: null }), 'readme-crypto-ticker-latest.json');
  assert.equal(pageFileName({ kind: 'readme', id: 'crypto-ticker', version: '1.2.0-beta.1' }), 'readme-crypto-ticker-1.2.0-beta.1.json');
  assert.equal(pageFileName({ kind: 'plugin', id: '../../etc' }), null);
  assert.equal(pageFileName({ kind: 'readme', id: 'crypto-ticker', version: '../x' }), null);
  assert.equal(pageFileName({ kind: 'publisher', handle: 'a/b' }), null);
});
