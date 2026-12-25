/**
 * The live kill switch: cache first at boot, a fetch only when a marketplace
 * plugin is installed, the last known list kept offline or on a refusal, one
 * warning for a list long expired, one notification per wave of revocations.
 */
import '../../test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FIXTURE_NOW, revocationsPayload, throwawaySigner } from '../../../tests/helpers/marketplace-documents.js';
import type { PluginStatus } from '../loader.js';

const { MarketplaceDocumentStore } = await import('./store.js');
const { RevocationWatch, ALERTS_FILE } = await import('./revocation-watch.js');

const signer = throwawaySigner();
const DAY = 86_400_000;

const entry = (pluginId: string, message = 'malware found') => ({
  id: 'rev-0123456789ab',
  target: { type: 'plugin', pluginId, version: '*' },
  reason: 'malware',
  message,
  revokedAt: '2026-12-11T00:00:00Z',
});

function listBody(seq: number, entries: unknown[] = [entry('crypto-ticker')], over: Record<string, unknown> = {}): string {
  return signer.sign(revocationsPayload({ seq, entries, ...over }));
}

type Setup = {
  dir?: string;
  now?: Date;
  source?: (() => Promise<string | Buffer>) | null;
  marketplace?: boolean;
  staleDays?: number;
};

function setup(opts: Setup = {}) {
  const dir = opts.dir ?? join(mkdtempSync(join(tmpdir(), 'timon-revocation-watch-')), 'marketplace');
  let now = opts.now ?? FIXTURE_NOW;
  const store = new MarketplaceDocumentStore({ dir, keys: () => [signer.key], now: () => now });
  const calls = { apply: 0, stale: [] as unknown[] };
  let marketplace = opts.marketplace ?? true;
  const watch = new RevocationWatch({
    store,
    source: opts.source === undefined ? null : opts.source,
    hasMarketplacePlugins: () => marketplace,
    apply: async () => { calls.apply += 1; },
    staleAfterDays: opts.staleDays === undefined ? undefined : () => opts.staleDays as number,
    onStale: (stale) => { calls.stale.push(stale); },
    alertsFile: join(dir, ALERTS_FILE),
    now: () => now,
    log: () => {},
  });
  return {
    dir, store, watch, calls,
    setNow: (next: Date) => { now = next; },
    setMarketplace: (next: boolean) => { marketplace = next; },
  };
}

const revoked = (w: { isRevoked(subject: { id: string }): { revoked: boolean } }, id = 'crypto-ticker') => w.isRevoked({ id }).revoked;

test('at boot the cached list applies before any request', async () => {
  const first = setup({ source: async () => listBody(3) });
  assert.equal((await first.watch.refresh()).status, 'applied');

  let fetched = 0;
  const next = setup({ dir: first.dir, source: async () => { fetched += 1; throw new Error('offline'); } });
  next.watch.loadCache();
  assert.equal(revoked(next.watch), true, 'the cache alone revokes');
  assert.equal(fetched, 0, 'loading the cache asks nothing of the network');
});

test('without a marketplace plugin installed, nothing is requested', async () => {
  let fetched = 0;
  const s = setup({ marketplace: false, source: async () => { fetched += 1; return listBody(3); } });
  assert.deepEqual(await s.watch.refresh(), { status: 'skipped', why: 'no-marketplace-plugin' });
  assert.equal(fetched, 0);
});

test('without a configured catalog, the cache alone applies', async () => {
  const s = setup({ source: null });
  assert.deepEqual(await s.watch.refresh(), { status: 'skipped', why: 'no-source' });
});

test('a new list recomposes the plugins once; the same list again does not', async () => {
  let body = listBody(3);
  const s = setup({ source: async () => body });
  assert.deepEqual(await s.watch.refresh(), { status: 'applied', seq: 3 });
  assert.equal(s.calls.apply, 1);
  assert.equal(revoked(s.watch), true);
  assert.deepEqual(await s.watch.refresh(), { status: 'unchanged', seq: 3 });
  assert.equal(s.calls.apply, 1);

  body = listBody(4, []);
  assert.deepEqual(await s.watch.refresh(), { status: 'applied', seq: 4 });
  assert.equal(s.calls.apply, 2);
  assert.equal(revoked(s.watch), false, 'a lifted revocation');
});

test('offline, the last known list stays applied', async () => {
  let online = true;
  const s = setup({ source: async () => { if (!online) throw new Error('ENOTFOUND'); return listBody(3); } });
  await s.watch.refresh();
  online = false;
  const outcome = await s.watch.refresh();
  assert.equal(outcome.status, 'offline');
  assert.equal(revoked(s.watch), true);
  assert.equal(s.calls.apply, 1);
});

test('a refused list (replay, forged) leaves the last known one applied', async () => {
  let body = listBody(5);
  const s = setup({ source: async () => body });
  await s.watch.refresh();
  body = listBody(4, []);
  assert.equal((await s.watch.refresh()).status, 'refused', 'an older seq is a replay');
  body = throwawaySigner('timon-marketplace-throwaway').sign(revocationsPayload({ seq: 9, entries: [] }));
  const forged = await s.watch.refresh();
  assert.equal(forged.status, 'refused', 'another key under the same id does not verify');
  assert.equal(revoked(s.watch), true);
});

test('a list expired for more than N days warns once, survives a restart, and never stops applying', async () => {
  const s = setup({ source: async () => listBody(3) });
  await s.watch.refresh();
  // expiresAt is 2026-12-18; the default N is 30 days.
  s.setNow(new Date(Date.parse('2026-12-18T00:00:00Z') + 29 * DAY));
  assert.equal(s.watch.checkStale(), null);
  s.setNow(new Date(Date.parse('2026-12-18T00:00:00Z') + 31 * DAY));
  assert.deepEqual(s.watch.checkStale(), { seq: 3, expiresAt: '2026-12-18T00:00:00Z', days: 31 });
  s.watch.checkStale();
  assert.equal(s.calls.stale.length, 1, 'once per list');
  assert.equal(revoked(s.watch), true, 'still applied');

  const restarted = setup({ dir: s.dir, now: new Date(Date.parse('2026-12-18T00:00:00Z') + 32 * DAY) });
  restarted.watch.loadCache();
  restarted.watch.checkStale();
  assert.equal(restarted.calls.stale.length, 0, 'a restart does not repeat it');
});

test('N is configurable; without a marketplace plugin nobody is warned', async () => {
  const s = setup({ source: async () => listBody(3), staleDays: 5 });
  await s.watch.refresh();
  s.setNow(new Date(Date.parse('2026-12-18T00:00:00Z') + 6 * DAY));
  s.setMarketplace(false);
  assert.equal(s.watch.checkStale(), null, 'no marketplace plugin left: nothing to warn about');
  s.setMarketplace(true);
  assert.equal(s.watch.checkStale()?.days, 6);
});

function record(over: Partial<PluginStatus>): PluginStatus {
  return {
    id: 'crypto-ticker', pkg: '@acme/crypto-ticker', dir: '/x', version: '1.0.0',
    state: 'active', reason: null, error: null, manifest: null, client: false, signed: true, signature: null,
    ...over,
  };
}

test('each wave of revocations is announced once, across restarts; a lifted one is announced again if revoked again', () => {
  const s = setup();
  const hit = record({ state: 'skipped', reason: 'skipped:revoked', error: 'malware found' });
  assert.deepEqual(s.watch.observe([hit]), [{ id: 'crypto-ticker', pkg: '@acme/crypto-ticker', version: '1.0.0', message: 'malware found' }]);
  assert.deepEqual(s.watch.observe([hit]), []);

  const restarted = setup({ dir: s.dir });
  assert.deepEqual(restarted.watch.observe([hit]), [], 'the same revocation after a restart');
  const other = record({ id: 'other', pkg: '@acme/other', state: 'skipped', reason: 'skipped:revoked', error: 'policy' });
  assert.deepEqual(restarted.watch.observe([hit, other]).map((p) => p.id), ['other'], 'only the new one');

  assert.deepEqual(restarted.watch.observe([record({})]), [], 'lifted');
  assert.deepEqual(restarted.watch.observe([hit]).map((p) => p.id), ['crypto-ticker'], 'revoked again');
});

test('start() fetches at once then on its interval; the first marketplace plugin installed triggers a fetch', async () => {
  let fetched = 0;
  const s = setup({ marketplace: false });
  const watch = new RevocationWatch({
    store: s.store,
    source: async () => { fetched += 1; return listBody(3); },
    hasMarketplacePlugins: () => marketplace,
    apply: async () => {},
    // Wide enough that a loaded machine cannot slip a tick into the first two short waits.
    intervalMs: 250,
    now: () => FIXTURE_NOW,
    log: () => {},
  });
  let marketplace = false;
  watch.start();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(watch.lastOutcome(), { status: 'skipped', why: 'no-marketplace-plugin' });
  marketplace = true;
  watch.observe([]);
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(fetched, 1, 'fetched as soon as a marketplace plugin is there');
  await new Promise((resolve) => setTimeout(resolve, 400));
  watch.stop();
  assert.ok(fetched >= 2, 'and again on the interval');
  const settled = fetched;
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(fetched, settled, 'stop() ends the schedule');
});
