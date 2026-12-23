/**
 * The reader's algorithm (site PRD-MARKETPLACE §4.4) on the site's own signed
 * fixtures and TEST key, then on throwaway envelopes for each refusal.
 */
import '../../test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  FIXTURE_NOW,
  decodePayload,
  fixtureEnvelope,
  fixtureText,
  revocationsPayload,
  siteTestKey,
  throwawaySigner,
} from '../../../tests/helpers/marketplace-documents.js';

const { verifyMarketplaceDocument, marketplaceKeys, MAX_DOCUMENT_BYTES } = await import('./envelope.js');
const { PLUGIN_PUBLIC_KEYS } = await import('../pubkey.js');

const KEYS = [siteTestKey()];
const opts = { keys: KEYS, now: FIXTURE_NOW };

test('the site fixtures verify with its TEST key', () => {
  const index = verifyMarketplaceDocument('catalog-index', fixtureText('catalog-index.json'), opts);
  assert.equal(index.ok, true);
  if (!index.ok) return;
  assert.equal(index.payload.seq, 42);
  assert.equal(index.keyId, 'timon-marketplace-test');
  assert.equal(index.expired, false);
  assert.deepEqual(index.payload.plugins.map((plugin) => plugin.id), ['kanban-stats', 'multi-user', 'pomodoro-widget', 'weather']);
  const yanked = index.payload.plugins[0]?.versions.find((entry) => entry.version === '1.4.0');
  assert.equal(yanked?.yanked?.reason, 'Corrupts the widget layout on first load; use 1.4.1.');

  const revocations = verifyMarketplaceDocument('revocations', fixtureText('revocations.json'), opts);
  assert.equal(revocations.ok, true);
  if (revocations.ok) assert.equal(revocations.payload.entries.length, 6);
});

test('a parsed object is accepted as well as the raw body', () => {
  assert.equal(verifyMarketplaceDocument('revocations', fixtureEnvelope('revocations.json'), opts).ok, true);
  assert.equal(verifyMarketplaceDocument('revocations', Buffer.from(fixtureText('revocations.json')), opts).ok, true);
});

test('an altered payload byte fails the signature', () => {
  const envelope = fixtureEnvelope('catalog-index.json');
  const payload = decodePayload(envelope);
  (payload.plugins as Array<{ trust: string }>)[1]!.trust = 'verified';
  envelope.payload = Buffer.from(JSON.stringify(payload)).toString('base64');
  const result = verifyMarketplaceDocument('catalog-index', envelope, opts);
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reason, 'bad_signature');
});

test('an altered signature fails', () => {
  const envelope = fixtureEnvelope('revocations.json');
  const signature = envelope.signature as { sig: string };
  const sig = Buffer.from(signature.sig, 'base64');
  sig[10] = (sig[10] ?? 0) ^ 0x01;
  signature.sig = sig.toString('base64');
  const result = verifyMarketplaceDocument('revocations', envelope, opts);
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reason, 'bad_signature');
});

test('a document of one kind replayed as the other fails on the domain', () => {
  const asIndex = verifyMarketplaceDocument('catalog-index', fixtureText('revocations.json'), opts);
  assert.equal(asIndex.ok, false);
  if (!asIndex.ok) assert.equal(asIndex.reason, 'bad_signature');
  const asList = verifyMarketplaceDocument('revocations', fixtureText('catalog-index.json'), opts);
  assert.equal(asList.ok, false);
  if (!asList.ok) assert.equal(asList.reason, 'bad_signature');

  // Signed under the right domain for the kind it claims, read as the other.
  const signer = throwawaySigner();
  const crossed = signer.sign(revocationsPayload(), { domainOf: 'catalog-index' });
  const result = verifyMarketplaceDocument('catalog-index', crossed, { keys: [signer.key], now: FIXTURE_NOW });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reason, 'wrong_kind');
  const asItself = verifyMarketplaceDocument('revocations', crossed, { keys: [signer.key], now: FIXTURE_NOW });
  assert.equal(asItself.ok, false);
  if (!asItself.ok) assert.equal(asItself.reason, 'bad_signature');
});

test('envelope seq or expires that differ from the signed payload are refused', () => {
  for (const change of [{ seq: 8 }, { expires: '2026-12-25T00:00:00Z' }] as const) {
    const envelope = { ...fixtureEnvelope('revocations.json'), ...change };
    const result = verifyMarketplaceDocument('revocations', envelope, opts);
    assert.equal(result.ok, false, JSON.stringify(change));
    if (!result.ok) assert.equal(result.reason, 'envelope_mismatch');
  }
});

test('an unknown key, a key outside the marketplace and an expired key are refused', () => {
  const unknown = verifyMarketplaceDocument('revocations', fixtureText('revocations.json'), { keys: [], now: FIXTURE_NOW });
  assert.equal(unknown.ok, false);
  if (!unknown.ok) assert.equal(unknown.reason, 'unknown_key');

  // The same key material without the marketplace flag never speaks for the catalog.
  const { marketplace: _flag, ...plain } = siteTestKey();
  const unflagged = verifyMarketplaceDocument('revocations', fixtureText('revocations.json'), { keys: [plain], now: FIXTURE_NOW });
  assert.equal(unflagged.ok, false);
  if (!unflagged.ok) assert.equal(unflagged.reason, 'unknown_key');

  const expired = verifyMarketplaceDocument('revocations', fixtureText('revocations.json'), {
    keys: [siteTestKey({ expiresAt: '2026-12-12T00:00:00Z' })],
    now: FIXTURE_NOW,
  });
  assert.equal(expired.ok, false);
  if (!expired.ok) assert.equal(expired.reason, 'expired_key');
});

test('a key a revocation already names is refused', () => {
  const result = verifyMarketplaceDocument('catalog-index', fixtureText('catalog-index.json'), {
    ...opts,
    revokedKeyIds: new Set(['timon-marketplace-test']),
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reason, 'revoked_key');
});

test('seq lower than the last accepted is a replay; equal is the same document', () => {
  const lower = verifyMarketplaceDocument('catalog-index', fixtureText('catalog-index.json'), { ...opts, lastSeq: 43 });
  assert.equal(lower.ok, false);
  if (!lower.ok) assert.equal(lower.reason, 'replay');
  assert.equal(verifyMarketplaceDocument('catalog-index', fixtureText('catalog-index.json'), { ...opts, lastSeq: 42 }).ok, true);
  assert.equal(verifyMarketplaceDocument('catalog-index', fixtureText('catalog-index.json'), { ...opts, lastSeq: 41 }).ok, true);
});

test('an expired list is applied with a warning, never refused', () => {
  const result = verifyMarketplaceDocument('revocations', fixtureText('revocations.json'), { keys: KEYS, now: new Date('2027-03-01T00:00:00Z') });
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.expired, true);
});

test('unknown fields are ignored, in the envelope and in the payload', () => {
  const signer = throwawaySigner();
  const payload = revocationsPayload({
    futureField: { nested: true },
    entries: [{
      id: 'rev-0a1b2c3d4e5f',
      target: { type: 'plugin', pluginId: 'crypto-ticker', version: '*', note: 'later' },
      reason: 'malware',
      message: 'Steals secrets.',
      revokedAt: '2026-12-03T22:10:00Z',
      severity: 'high',
    }],
  });
  const envelope = { ...(JSON.parse(signer.sign(payload)) as Record<string, unknown>), mirror: 'eu-1' };
  const result = verifyMarketplaceDocument('revocations', envelope, { keys: [signer.key], now: FIXTURE_NOW });
  assert.equal(result.ok, true);
});

test('a payload that breaks the schema is refused after the signature', () => {
  const signer = throwawaySigner();
  const tooLong = signer.sign(revocationsPayload({ expiresAt: '2026-12-25T00:00:00Z' }));
  const result = verifyMarketplaceDocument('revocations', tooLong, { keys: [signer.key], now: FIXTURE_NOW });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reason, 'invalid_payload');
});

test('a malformed or oversized envelope is refused before any key is looked up', () => {
  const cases: Array<[unknown, string]> = [
    ['not json', 'malformed'],
    [{ payload: 'x', signature: {} }, 'malformed'],
    [{ ...fixtureEnvelope('revocations.json'), signature: { alg: 'rsa', keyId: 'timon-marketplace-test', sig: 'x' } }, 'malformed'],
    [' '.repeat(MAX_DOCUMENT_BYTES + 1), 'too_large'],
  ];
  for (const [input, reason] of cases) {
    const result = verifyMarketplaceDocument('revocations', input, opts);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.reason, reason);
  }
});

test('no message quotes the signature or the payload', () => {
  const envelope = fixtureEnvelope('revocations.json');
  const result = verifyMarketplaceDocument('revocations', envelope, { keys: [], now: FIXTURE_NOW });
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.ok(!result.message.includes((envelope.signature as { sig: string }).sig));
  assert.ok(!result.message.includes(String(envelope.payload).slice(0, 20)));
});

test('the production registry holds no marketplace key yet, and never the TEST key', () => {
  assert.equal(PLUGIN_PUBLIC_KEYS.some((key) => key.keyId === 'timon-marketplace-test'), false);
  for (const key of marketplaceKeys(PLUGIN_PUBLIC_KEYS)) assert.match(key.keyId, /^timon-marketplace-\d{4}-\d{2}$/);
});
