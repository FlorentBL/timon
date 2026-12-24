/**
 * Revocation resolution on the five target types of the contract, from the
 * site's signed fixture list.
 */
import '../../test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FIXTURE_NOW, fixtureText, revocationsPayload, siteTestKey, throwawaySigner } from '../../../tests/helpers/marketplace-documents.js';

const { verifyMarketplaceDocument } = await import('./envelope.js');
const { RevocationIndex, subjectOfIndexVersion } = await import('./revocation.js');

function fixtureIndex() {
  const verified = verifyMarketplaceDocument('revocations', fixtureText('revocations.json'), { keys: [siteTestKey()], now: FIXTURE_NOW });
  if (!verified.ok) throw new Error(verified.message);
  return RevocationIndex.fromPayload(verified.payload);
}

const index = fixtureIndex();

test('the fixture list is read whole', () => {
  assert.equal(index.size, 6);
  assert.deepEqual(index.skipped, []);
});

test('plugin target: every version with "*"', () => {
  for (const version of ['0.9.0', '2.0.0', undefined]) {
    const verdict = index.isRevoked({ id: 'crypto-ticker', version });
    assert.equal(verdict.revoked, true);
    if (verdict.revoked) {
      assert.equal(verdict.reason, 'malware');
      assert.equal(verdict.entryId, 'rev-0a1b2c3d4e5f');
      assert.equal(verdict.message, 'Sends the secrets it reads to a third-party host.');
    }
  }
});

test('plugin target: one version only', () => {
  const hit = index.isRevoked({ id: 'kanban-stats', version: '1.3.2' });
  assert.equal(hit.revoked, true);
  if (hit.revoked) assert.equal(hit.reason, 'security');
  assert.equal(index.isRevoked({ id: 'kanban-stats', version: '1.4.1' }).revoked, false);
  assert.equal(index.isRevoked({ id: 'kanban-stats' }).revoked, false);
});

test('content target: by SIGNATURE.hash, whatever the id', () => {
  const hash = '3c88efadbbeabff436dd6078da503f58014932f6a503158104683e842ad24a9e';
  const verdict = index.isRevoked({ id: 'a-renamed-copy', version: '1.0.0', contentHash: hash });
  assert.equal(verdict.revoked, true);
  if (verdict.revoked) assert.deepEqual(verdict.target, { type: 'content', contentHash: hash });
  assert.equal(index.isRevoked({ contentHash: hash.toUpperCase() }).revoked, true);
});

test('archive target: by the SHA-256 of the .tgz', () => {
  const sha = 'a1b1231ecfac5af938fd9613da1b147307198064cdb44f6da336e1578f284112';
  const verdict = index.isRevoked({ archiveSha256: sha });
  assert.equal(verdict.revoked, true);
  if (verdict.revoked) assert.equal(verdict.target.type, 'archive');
  // The archive digest is not the content hash: no cross-match.
  assert.equal(index.isRevoked({ contentHash: sha }).revoked, false);
});

test('publisher-key target: by SIGNATURE.publisher.keyId', () => {
  const verdict = index.isRevoked({ publisherKeyId: 'pub-7f3a9c0d12e4b5a6' });
  assert.equal(verdict.revoked, true);
  if (verdict.revoked) assert.equal(verdict.reason, 'key-compromise');
  // The same id given as the signing key is another target.
  assert.equal(index.isRevoked({ keyId: 'pub-7f3a9c0d12e4b5a6' }).revoked, false);
});

test('signing-key target: by SIGNATURE.keyId, and listed as a revoked key', () => {
  const verdict = index.isRevoked({ id: 'weather', version: '1.0.0', keyId: 'timon-marketplace-2026-10' });
  assert.equal(verdict.revoked, true);
  if (verdict.revoked) assert.equal(verdict.target.type, 'signing-key');
  assert.deepEqual([...index.revokedSigningKeys()], ['timon-marketplace-2026-10']);
  assert.equal(index.isRevoked({ keyId: 'timon-marketplace-test' }).revoked, false);
});

test('a subject nothing names is not revoked; an empty index revokes nothing', () => {
  assert.deepEqual(index.isRevoked({ id: 'pomodoro-widget', version: '0.3.0', keyId: 'timon-marketplace-test' }), { revoked: false });
  assert.deepEqual(index.isRevoked({}), { revoked: false });
  assert.deepEqual(RevocationIndex.empty().isRevoked({ id: 'crypto-ticker' }), { revoked: false });
});

test('several matches: all listed, the first of the list gives the reason', () => {
  const verdict = index.isRevoked({
    id: 'crypto-ticker',
    version: '0.9.0',
    archiveSha256: 'a1b1231ecfac5af938fd9613da1b147307198064cdb44f6da336e1578f284112',
    keyId: 'timon-marketplace-2026-10',
  });
  assert.equal(verdict.revoked, true);
  if (!verdict.revoked) return;
  assert.equal(verdict.entryId, 'rev-0a1b2c3d4e5f');
  assert.deepEqual(verdict.matches.map((match) => match.entryId), ['rev-0a1b2c3d4e5f', 'rev-3d4e5f607182', 'rev-5f60718293a4']);
});

test('an entry this daemon cannot read is skipped, the others still apply', () => {
  const signer = throwawaySigner();
  const entry = (id: string, target: Record<string, unknown>, reason = 'malware') => ({ id, target, reason, message: 'Revoked.', revokedAt: '2026-12-03T22:10:00Z' });
  const payload = revocationsPayload({
    entries: [
      entry('rev-aaaaaaaaaaaa', { type: 'publisher-domain', domain: 'evil.example' }),
      entry('rev-bbbbbbbbbbbb', { type: 'content', contentHash: 'NOT-A-HASH' }),
      entry('rev-cccccccccccc', { type: 'plugin', pluginId: 'crypto-ticker', version: '*' }, 'trademark'),
    ],
  });
  const verified = verifyMarketplaceDocument('revocations', signer.sign(payload), { keys: [signer.key], now: FIXTURE_NOW });
  assert.equal(verified.ok, true);
  if (!verified.ok) return;
  const built = RevocationIndex.fromPayload(verified.payload);
  assert.equal(built.size, 1);
  assert.deepEqual(built.skipped.map((skip) => [skip.entryId, skip.why.startsWith('unknown') ? 'unknown' : 'invalid']), [
    ['rev-aaaaaaaaaaaa', 'unknown'],
    ['rev-bbbbbbbbbbbb', 'invalid'],
  ]);
  // A reason added on the site later still revokes, read as `other`.
  const verdict = built.isRevoked({ id: 'crypto-ticker' });
  assert.equal(verdict.revoked, true);
  if (verdict.revoked) assert.equal(verdict.reason, 'other');
});

test('an index version maps to its subject on four target types', () => {
  const subject = subjectOfIndexVersion('kanban-stats', {
    version: '1.3.2',
    channel: 'stable',
    sha256: 'a'.repeat(64),
    size: 1,
    url: 'https://timon-ai.com/dl/kanban-stats/1.3.2.tgz',
    contentHash: 'b'.repeat(64),
    signatureKeyId: 'timon-marketplace-test',
    apiVersion: 20,
    engines: { node: '>=22' },
    permissions: [],
    publishedAt: '2026-11-01T00:00:00Z',
    yanked: null,
  });
  assert.deepEqual(subject, {
    id: 'kanban-stats',
    version: '1.3.2',
    keyId: 'timon-marketplace-test',
    contentHash: 'b'.repeat(64),
    archiveSha256: 'a'.repeat(64),
  });
  assert.equal(index.isRevoked(subject).revoked, true);
});
