/**
 * The catalog service: the signed index fetched, verified and cached; an
 * invalid signature ignored; offline and network failures answered from the
 * last known state; pages read from their cache while fresh.
 */
import '../../test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decodePayload, FIXTURE_NOW, fixtureEnvelope, fixtureText, siteTestKey, throwawaySigner } from '../../../tests/helpers/marketplace-documents.js';

const { MarketplaceDocumentStore } = await import('../../plugins/marketplace/store.js');
const { CatalogError, MarketplaceClient } = await import('../../plugins/marketplace/client.js');
const { MarketplacePageCache } = await import('../../plugins/marketplace/pages.js');
const { FILL_CONCURRENCY, FILL_MAX_AGE_MS, MarketplaceService, PAGE_TTL_MS } = await import('./service.js');

const PAGE = {
  id: 'kanban-stats',
  publisher: { handle: 'acme-tools', displayName: 'Acme tools', verified: true },
  trust: 'verified',
  label: 'Kanban statistics',
  description: 'Burn-down charts for your board.',
  categories: ['productivity'],
  keywords: ['burndown'],
  latest: { stable: '1.4.1', beta: '2.0.0-beta.1' },
  permissions: ['kanban:read', 'storage'],
};

type Harness = {
  service: InstanceType<typeof MarketplaceService>;
  store: InstanceType<typeof MarketplaceDocumentStore>;
  calls: string[];
  changes: number[];
  filled: number[];
  clock: { now: Date };
  setOnline: (value: boolean) => void;
  respond: (responder: (url: string) => Response) => void;
};

function harness(dir = mkdtempSync(join(tmpdir(), 'timon-marketplace-service-')), keys = [siteTestKey()]): Harness {
  const clock = { now: FIXTURE_NOW };
  let online = true;
  let responder: (url: string) => Response = () => new Response('', { status: 503 });
  const calls: string[] = [];
  const changes: number[] = [];
  const filled: number[] = [];
  const store = new MarketplaceDocumentStore({ dir, keys: () => keys, now: () => clock.now });
  store.load();
  const client = new MarketplaceClient({
    baseUrl: () => 'https://catalog.example.com',
    allowed: () => online,
    fetch: async (url) => { calls.push(url); return responder(url); },
  });
  const service = new MarketplaceService({
    store,
    client,
    pages: new MarketplacePageCache(dir),
    online: () => online,
    apiVersion: 24,
    now: () => clock.now,
    onIndexChanged: (seq) => { changes.push(seq); },
    onPagesFilled: (seq) => { filled.push(seq); },
    log: () => undefined,
  });
  return {
    service, store, calls, changes, filled, clock,
    setOnline: (value) => { online = value; },
    respond: (next) => { responder = next; },
  };
}

function indexResponder(url: string): Response {
  if (url.endsWith('/api/v1/catalog/index.json')) return new Response(fixtureText('catalog-index.json'));
  if (url.endsWith('/api/v1/plugins/kanban-stats')) return Response.json(PAGE);
  return new Response('', { status: 404 });
}

test('refresh: the signed index is verified, listed, and announced once', async () => {
  const h = harness();
  h.respond(indexResponder);
  assert.equal(await h.service.refresh(), 'updated');
  assert.deepEqual(h.changes, [42]);
  assert.equal(await h.service.refresh(), 'unchanged');
  assert.deepEqual(h.changes, [42], 'the same index announces nothing');

  const stable = h.service.list();
  assert.deepEqual(stable.items.map((item) => [item.id, item.version, item.compatible]), [
    ['kanban-stats', '1.4.1', true],
    ['multi-user', '1.0.0', true],
    ['pomodoro-widget', '0.3.0', true],
    ['weather', '1.1.0', true],
  ]);
  assert.deepEqual(stable.items.map((item) => item.access ?? 'free'), ['free', 'pro', 'free', 'free'], 'the list says which plugin is Pro');
  assert.equal(stable.index.seq, 42);
  const beta = h.service.list({ channel: 'beta' }).items.find((item) => item.id === 'kanban-stats');
  assert.equal(beta?.version, '2.0.0-beta.1');
  assert.equal(beta?.compatible, false, 'API 28 is above this daemon\'s 24: shown, not offered');
  assert.equal(h.service.indexed('weather')?.trust, 'official');
});

test('an index whose signature does not verify is ignored, the one held stays', async () => {
  const h = harness();
  h.respond(indexResponder);
  await h.service.refresh();
  const forged = fixtureEnvelope('catalog-index.json');
  const signature = forged.signature as { sig: string };
  forged.signature = { ...signature, sig: `${signature.sig.startsWith('A') ? 'B' : 'A'}${signature.sig.slice(1)}` };
  h.respond(() => Response.json(forged));
  assert.equal(await h.service.refresh(), 'failed');
  assert.equal(h.service.status().lastRefresh?.error, 'invalid_response');
  assert.equal(h.service.list().total, 4, 'the last valid index is still the catalog');
  assert.deepEqual(h.changes, [42]);
});

test('the signed index may select plugins; an unreadable value is dropped, the entry kept', async () => {
  const signer = throwawaySigner();
  const fixture = decodePayload(fixtureEnvelope('catalog-index.json')) as { plugins: Record<string, unknown>[] };
  const served = async (values: unknown[]) => {
    const h = harness(undefined, [signer.key]);
    h.respond(() => new Response(signer.sign({
      ...fixture,
      plugins: fixture.plugins.map((plugin, i) => (values[i] === undefined ? plugin : { ...plugin, featured: values[i] })),
    })));
    assert.equal(await h.service.refresh(), 'updated');
    return h.service.list().items.map((item) => ('featured' in item ? item.featured : 'none'));
  };

  assert.deepEqual(await served([true, 2, false]), [true, 2, false, 'none']);
  assert.deepEqual(await served([]), ['none', 'none', 'none', 'none'], 'an index without the field stays valid');
  assert.deepEqual(await served(['yes', -1, 1.5]), ['none', 'none', 'none', 'none']);
  assert.deepEqual(await served([100000, null, { rank: 1 }]), ['none', 'none', 'none', 'none']);
});

test('an unsigned or malformed index never becomes a catalog', async () => {
  const h = harness();
  h.respond(() => Response.json({ plugins: [{ id: 'evil-plugin' }] }));
  assert.equal(await h.service.refresh(), 'failed');
  const empty = h.service.list();
  assert.deepEqual([empty.items, empty.total, empty.index], [[], 0, { seq: null, expiresAt: null, expired: false, source: null }]);
  assert.ok(empty.categories.every((category) => category.count === 0));
});

test('offline: nothing is requested, the cached state answers', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'timon-marketplace-service-'));
  const first = harness(dir);
  first.respond(indexResponder);
  await first.service.refresh();
  await first.service.plugin('kanban-stats');

  // A new process, Timon set offline.
  const h = harness(dir);
  h.setOnline(false);
  h.clock.now = new Date(FIXTURE_NOW.getTime() + PAGE_TTL_MS + 1);
  assert.equal(await h.service.refresh(), 'offline');
  assert.equal(h.service.list().total, 4, 'the cached index is read back');
  assert.equal(h.service.list().index.source, 'cache');
  const page = await h.service.plugin('kanban-stats');
  assert.equal(page.stale, true);
  assert.equal(page.page.label, 'Kanban statistics');
  await assert.rejects(h.service.publisher('acme-tools'), (error: unknown) => error instanceof CatalogError && error.code === 'offline');
  assert.deepEqual(h.calls, [], 'not a single request left');
});

test('network failure: the last known index and pages stay', async () => {
  const h = harness();
  h.respond(indexResponder);
  await h.service.refresh();
  await h.service.plugin('kanban-stats');
  h.respond(() => { throw new TypeError('fetch failed'); });
  assert.equal(await h.service.refresh(), 'failed');
  assert.equal(h.service.status().lastRefresh?.error, 'network');
  assert.equal(h.service.list().total, 4);
  h.clock.now = new Date(FIXTURE_NOW.getTime() + PAGE_TTL_MS + 1);
  const page = await h.service.plugin('kanban-stats');
  assert.equal(page.stale, true);
  await assert.rejects(h.service.publisher('acme-tools'), (error: unknown) => error instanceof CatalogError && error.code === 'network');
});

test('pages: fresh from the cache, searched locally, dropped on a 404', async () => {
  const h = harness();
  h.respond(indexResponder);
  await h.service.refresh();
  await h.service.plugin('kanban-stats');
  const before = h.calls.length;
  assert.equal((await h.service.plugin('kanban-stats')).stale, false);
  assert.equal(h.calls.length, before, 'a fresh page is not requested again');

  assert.deepEqual(h.service.list({ q: 'BURN' }).items.map((item) => item.id), ['kanban-stats'], 'keywords of a cached page match');
  assert.deepEqual(h.service.list({ q: 'jdoe' }).items.map((item) => item.id), ['pomodoro-widget'], 'the publisher matches');
  assert.equal(h.service.list({ q: 'Kanban' }).items[0]?.label, 'Kanban statistics');
  assert.deepEqual(h.service.list({ limit: 1, offset: 2 }).items.map((item) => item.id), ['pomodoro-widget']);

  h.clock.now = new Date(FIXTURE_NOW.getTime() + PAGE_TTL_MS + 1);
  h.respond(() => new Response('', { status: 404 }));
  await assert.rejects(h.service.plugin('kanban-stats'), (error: unknown) => error instanceof CatalogError && error.code === 'not_found');
  h.respond(() => { throw new TypeError('fetch failed'); });
  await assert.rejects(h.service.plugin('kanban-stats'), 'the copy went with the 404');
});

function pageResponder(url: string): Response {
  const match = url.match(/\/api\/v1\/plugins\/([a-z0-9-]+)$/);
  if (match?.[1] === 'weather') return new Response('', { status: 404 });
  if (match) {
    const latest = match[1] === 'kanban-stats' ? PAGE.latest : { stable: match[1] === 'multi-user' ? '1.0.0' : '0.3.0', beta: null };
    return Response.json({ ...PAGE, id: match[1], label: `Label of ${match[1]}`, latest });
  }
  return indexResponder(url);
}

test('a fill reads the pages the list lacks, once, and announces them', async () => {
  const h = harness();
  h.respond(pageResponder);
  await h.service.refresh();
  h.calls.length = 0;
  const [first, second] = [h.service.fillPages(), h.service.fillPages()];
  assert.equal(await first, 3);
  assert.equal(await second, 3, 'a fill in progress is shared');
  assert.equal(h.calls.length, 4, 'one request per plugin');
  assert.deepEqual(h.service.list().items.map((item) => item.label), ['Label of kanban-stats', 'Label of multi-user', 'Label of pomodoro-widget', null]);
  assert.deepEqual(h.filled, [42]);

  h.calls.length = 0;
  assert.equal(await h.service.fillPages(), 0);
  assert.deepEqual(h.calls.map((url) => url.split('/').at(-1)), ['weather'], 'only what the cache still lacks');

  h.calls.length = 0;
  h.clock.now = new Date(FIXTURE_NOW.getTime() + FILL_MAX_AGE_MS);
  assert.equal(await h.service.fillPages(), 3, 'a page a day old is read again');
});

test('a fill requests nothing offline, without an index, or once stopped', async () => {
  const empty = harness();
  empty.respond(pageResponder);
  assert.equal(await empty.service.fillPages(), 0);
  assert.deepEqual(empty.calls, []);

  const h = harness();
  h.respond(pageResponder);
  await h.service.refresh();
  h.calls.length = 0;
  h.setOnline(false);
  assert.equal(await h.service.fillPages(), 0);
  h.setOnline(true);
  h.service.stop();
  assert.equal(await h.service.fillPages(), 0);
  assert.deepEqual(h.calls, []);
});

test('a fill runs a few requests at a time and gives up on a site that fails', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'timon-marketplace-fill-'));
  const ids = Array.from({ length: 40 }, (_, i) => `plugin-${i}`);
  const store = {
    index: () => ({ seq: 1, plugins: ids.map((id) => ({ id, latest: { stable: '1.0.0', beta: null } })) }),
  } as unknown as InstanceType<typeof MarketplaceDocumentStore>;
  let running = 0;
  let peak = 0;
  let calls = 0;
  const service = new MarketplaceService({
    store,
    client: new MarketplaceClient({
      baseUrl: () => 'https://catalog.example.com',
      allowed: () => true,
      fetch: async () => {
        calls += 1;
        running += 1;
        peak = Math.max(peak, running);
        await new Promise((resolve) => setImmediate(resolve));
        running -= 1;
        return new Response('', { status: 503 });
      },
    }),
    pages: new MarketplacePageCache(dir),
    online: () => true,
    apiVersion: 24,
    log: () => undefined,
  });
  assert.equal(await service.fillPages(), 0);
  assert.equal(peak, FILL_CONCURRENCY);
  assert.ok(calls < ids.length, `gave up after ${calls} requests`);
});

test('search: every word, accents aside, and where each was found; categories filtered and counted', async () => {
  const h = harness();
  h.respond((url) => (url.endsWith('/api/v1/plugins/kanban-stats')
    ? Response.json({
      ...PAGE, label: 'Statistiques Kanban', description: 'Graphiques d\'avancement, à jour.', // french-ok: accented words under search
      publisher: { handle: 'acme-tools', displayName: 'Éditions Acme' }, // french-ok: accented words under search
      categories: ['development', 'finance'], keywords: ['modèle', 'burndown'], installs: 530, // french-ok: accented words under search
    })
    : indexResponder(url)));
  await h.service.refresh();
  await h.service.plugin('kanban-stats');

  const [entry] = h.service.list().items;
  assert.ok(entry);
  assert.deepEqual(
    [entry.categories, entry.keywords, entry.installs, entry.publisherName, entry.icon, entry.screenshots, entry.matches],
    [['development', 'other'], ['modèle', 'burndown'], 530, 'Éditions Acme', null, [], []], // french-ok: the fixture above
  );
  const unread = h.service.list().items[1];
  assert.deepEqual([unread?.categories, unread?.keywords, unread?.installs, unread?.publisherName], [[], [], null, null]);

  const hit = (q: string) => h.service.list({ q }).items.find((item) => item.id === 'kanban-stats')?.matches;
  assert.deepEqual(hit('statistiques MODELE'), [{ field: 'name', word: 'Statistiques' }, { field: 'keyword', word: 'modèle' }]); // french-ok: accents aside
  assert.deepEqual(hit('avancement'), [{ field: 'description', word: 'avancement' }]);
  assert.deepEqual(hit('finan editions'), [{ field: 'category', word: 'finance' }, { field: 'publisher', word: 'Éditions' }]); // french-ok: accents aside
  assert.equal(hit('statistiques absent'), undefined, 'every word must be found');

  assert.deepEqual(h.service.list({ category: 'development' }).items.map((item) => item.id), ['kanban-stats']);
  assert.equal(h.service.list({ category: 'other' }).total, 1);
  assert.equal(h.service.list({ category: 'voice' }).total, 0);
  assert.deepEqual(
    h.service.list({ q: 'weather', category: 'voice' }).categories.filter((category) => category.count > 0),
    [{ id: 'development', count: 1 }, { id: 'other', count: 1 }],
    'the counts are of the catalog, whatever is searched',
  );
});

test('a malformed id is not_found without a request', async () => {
  const h = harness();
  await assert.rejects(h.service.plugin('../x'), (error: unknown) => error instanceof CatalogError && error.code === 'not_found');
  await assert.rejects(h.service.readme('kanban-stats', 'latest'), (error: unknown) => error instanceof CatalogError && error.code === 'not_found');
  assert.deepEqual(h.calls, []);
});
