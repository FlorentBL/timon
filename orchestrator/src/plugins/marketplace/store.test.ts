/**
 * The disk cache of the marketplace documents: offline reads of the last
 * known valid state, an altered cache ignored, the replay floor kept apart.
 */
import '../../test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FIXTURE_NOW, fixtureText, revocationsPayload, siteTestKey, throwawaySigner } from '../../../tests/helpers/marketplace-documents.js';

const { MarketplaceDocumentStore, marketplaceCacheDir } = await import('./store.js');
const { TIMON_HOME } = await import('../../paths.js');

function freshDir(): string {
  return join(mkdtempSync(join(tmpdir(), 'timon-marketplace-')), 'marketplace');
}

function store(dir: string, now = FIXTURE_NOW, keys = [siteTestKey()]) {
  return new MarketplaceDocumentStore({ dir, keys: () => keys, now: () => now });
}

test('the cache lives under the Timon home', () => {
  assert.equal(marketplaceCacheDir(TIMON_HOME), join(TIMON_HOME, 'marketplace'));
});

test('nothing known: no index, nothing revoked, no warning', () => {
  const empty = store(freshDir());
  assert.deepEqual(empty.load(), []);
  assert.equal(empty.index(), null);
  assert.deepEqual(empty.isRevoked({ id: 'crypto-ticker' }), { revoked: false });
  assert.deepEqual(empty.status('revocations'), { seq: null, keyId: null, expiresAt: null, expired: false, source: null, lastSeq: null });
});

test('accepted documents are cached verbatim and read back offline', () => {
  const dir = freshDir();
  const online = store(dir);
  const list = online.accept('revocations', fixtureText('revocations.json'));
  const index = online.accept('catalog-index', fixtureText('catalog-index.json'));
  assert.equal(list.ok && index.ok, true);
  assert.equal(readFileSync(join(dir, 'revocations.json'), 'utf8'), fixtureText('revocations.json'));
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8')), { lastSeq: { 'catalog-index': 42, revocations: 7 } });
  assert.deepEqual(readdirSync(dir).filter((name) => name.endsWith('.tmp')), []);

  // A new process, no network.
  const offline = store(dir);
  assert.deepEqual(offline.load(), []);
  assert.equal(offline.index()?.seq, 42);
  assert.equal(offline.status('catalog-index').source, 'cache');
  assert.equal(offline.isRevoked({ id: 'crypto-ticker', version: '0.9.0' }).revoked, true);
});

test('an expired cache still applies, with a warning', () => {
  const dir = freshDir();
  store(dir).accept('revocations', fixtureText('revocations.json'));
  const later = store(dir, new Date('2027-02-01T00:00:00Z'));
  const warnings = later.load();
  assert.deepEqual(warnings.map((warning) => [warning.kind, warning.code]), [['revocations', 'expired']]);
  assert.equal(later.status('revocations').expired, true);
  assert.equal(later.isRevoked({ id: 'crypto-ticker' }).revoked, true);
});

test('an altered or corrupt cache file is ignored, the replay floor survives it', () => {
  const dir = freshDir();
  store(dir).accept('catalog-index', fixtureText('catalog-index.json'));
  const envelope = JSON.parse(fixtureText('catalog-index.json')) as { payload: string };
  const payload = JSON.parse(Buffer.from(envelope.payload, 'base64').toString('utf8')) as { plugins: Array<{ trust: string }> };
  payload.plugins[1]!.trust = 'verified';
  for (const altered of [
    JSON.stringify({ ...envelope, payload: Buffer.from(JSON.stringify(payload)).toString('base64') }),
    '{"payload": trunc',
    '',
  ]) {
    writeFileSync(join(dir, 'catalog-index.json'), altered);
    const reader = store(dir);
    const warnings = reader.load();
    assert.equal(reader.index(), null);
    assert.equal(warnings.length, 1);
    assert.equal(warnings[0]?.code, 'cache_ignored');
    assert.equal(reader.status('catalog-index').lastSeq, 42);
  }
  // A good document comes back from the network and replaces the bad file.
  const reader = store(dir);
  reader.load();
  assert.equal(reader.accept('catalog-index', fixtureText('catalog-index.json')).ok, true);
  assert.equal(store(dir).load().length, 0);
});

test('a corrupt state file falls back to the seq of the cached document', () => {
  const dir = freshDir();
  store(dir).accept('revocations', fixtureText('revocations.json'));
  writeFileSync(join(dir, 'state.json'), 'garbage');
  const reader = store(dir);
  assert.deepEqual(reader.load(), []);
  assert.equal(reader.status('revocations').lastSeq, 7);
});

test('seq going backwards is refused and leaves the held document and the cache untouched', () => {
  const dir = freshDir();
  const signer = throwawaySigner();
  const keyed = store(dir, FIXTURE_NOW, [signer.key]);
  assert.equal(keyed.accept('revocations', signer.sign(revocationsPayload({ seq: 9 }))).ok, true);
  const before = readFileSync(join(dir, 'revocations.json'), 'utf8');

  const replay = keyed.accept('revocations', signer.sign(revocationsPayload({ seq: 8 })));
  assert.equal(replay.ok, false);
  if (!replay.ok) assert.equal(replay.reason, 'replay');
  assert.equal(keyed.status('revocations').seq, 9);
  assert.equal(readFileSync(join(dir, 'revocations.json'), 'utf8'), before);

  // Same seq: the same document, accepted again without change.
  const same = keyed.accept('revocations', signer.sign(revocationsPayload({ seq: 9 })));
  assert.equal(same.ok && !same.changed, true);

  // The floor holds across a restart, even with the cached document gone.
  writeFileSync(join(dir, 'revocations.json'), 'lost');
  const restarted = store(dir, FIXTURE_NOW, [signer.key]);
  restarted.load();
  const late = restarted.accept('revocations', signer.sign(revocationsPayload({ seq: 8 })));
  assert.equal(late.ok, false);
  if (!late.ok) assert.equal(late.reason, 'replay');
});

test('seq is monotonic per kind: an index seq does not floor the list', () => {
  const dir = freshDir();
  const reader = store(dir);
  assert.equal(reader.accept('catalog-index', fixtureText('catalog-index.json')).ok, true);
  assert.equal(reader.accept('revocations', fixtureText('revocations.json')).ok, true);
  assert.deepEqual([reader.status('catalog-index').seq, reader.status('revocations').seq], [42, 7]);
});

test('a refused body never replaces the held document', () => {
  const dir = freshDir();
  const reader = store(dir);
  reader.accept('revocations', fixtureText('revocations.json'));
  const crossed = reader.accept('revocations', fixtureText('catalog-index.json'));
  assert.equal(crossed.ok, false);
  assert.equal(reader.status('revocations').seq, 7);
  assert.equal(reader.isRevoked({ id: 'crypto-ticker' }).revoked, true);
});

test('a signing-key revocation refuses that key and drops the index it signed', () => {
  const dir = freshDir();
  const leaked = throwawaySigner('timon-marketplace-2026-10');
  const current = throwawaySigner('timon-marketplace-2026-12');
  const reader = store(dir, FIXTURE_NOW, [leaked.key, current.key]);
  const indexPayload = (seq: number) => ({
    schema: 1, kind: 'catalog-index', seq, generatedAt: '2026-12-11T00:00:00Z', expiresAt: '2026-12-18T00:00:00Z', plugins: [],
  });
  assert.equal(reader.accept('catalog-index', leaked.sign(indexPayload(1))).ok, true);

  const list = current.sign(revocationsPayload({
    seq: 2,
    entries: [{ id: 'rev-5f60718293a4', target: { type: 'signing-key', keyId: 'timon-marketplace-2026-10' }, reason: 'key-compromise', message: 'Leaked.', revokedAt: '2026-12-11T00:00:00Z' }],
  }));
  const accepted = reader.accept('revocations', list);
  assert.equal(accepted.ok, true);
  assert.equal(reader.index(), null);

  const again = reader.accept('catalog-index', leaked.sign(indexPayload(5)));
  assert.equal(again.ok, false);
  if (!again.ok) assert.equal(again.reason, 'revoked_key');
  assert.equal(reader.accept('catalog-index', current.sign(indexPayload(6))).ok, true);

  // At the next boot, the cached list refuses the leaked key before the index is read.
  writeFileSync(join(dir, 'catalog-index.json'), leaked.sign(indexPayload(7)));
  const restarted = store(dir, FIXTURE_NOW, [leaked.key, current.key]);
  const warnings = restarted.load();
  assert.equal(restarted.index(), null);
  assert.match(warnings[0]?.message ?? '', /revoked_key/);
});

test('a cache folder that cannot be written keeps the document in memory', () => {
  const parent = mkdtempSync(join(tmpdir(), 'timon-marketplace-'));
  const blocker = join(parent, 'marketplace');
  writeFileSync(blocker, 'a file where the folder should be');
  const reader = store(blocker);
  const result = reader.accept('revocations', fixtureText('revocations.json'));
  assert.equal(result.ok, true);
  if (result.ok) assert.deepEqual(result.warnings.map((warning) => warning.code), ['cache_write_failed']);
  assert.equal(reader.isRevoked({ id: 'crypto-ticker' }).revoked, true);
  assert.equal(existsSync(join(parent, 'marketplace', 'state.json')), false);
});
