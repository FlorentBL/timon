/**
 * Test helpers of the marketplace reader: the site's TEST key and fixtures
 * (copied verbatim from the site, `src/plugins/marketplace/fixtures/`), and a
 * throwaway signer for the cases the fixtures do not cover (seq backwards,
 * expired list, envelope that lies). Never a production key.
 */
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PluginPublicKey } from '../../src/plugins/pubkey.js';
import { SIGNATURE_DOMAINS, type MarketplaceDocumentKind } from '../../src/plugins/marketplace/contract.js';

export const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'plugins', 'marketplace', 'fixtures');

/** Inside the fixtures' validity (2026-12-11 → 2026-12-18). */
export const FIXTURE_NOW = new Date('2026-12-12T12:00:00Z');

export function fixtureText(name: 'catalog-index.json' | 'revocations.json'): string {
  return readFileSync(join(FIXTURES, name), 'utf8');
}

export function fixtureEnvelope(name: 'catalog-index.json' | 'revocations.json'): Record<string, unknown> {
  return JSON.parse(fixtureText(name)) as Record<string, unknown>;
}

/** The site's TEST key, as the daemon's registry would carry it. */
export function siteTestKey(extra: Partial<PluginPublicKey> = {}): PluginPublicKey {
  const raw = JSON.parse(readFileSync(join(FIXTURES, 'marketplace-test-key.json'), 'utf8')) as { keyId: string; publicKeyPem: string };
  return { keyId: raw.keyId, publicKey: raw.publicKeyPem, marketplace: true, ...extra };
}

export function decodePayload(envelope: Record<string, unknown>): Record<string, unknown> {
  return JSON.parse(Buffer.from(String(envelope.payload), 'base64').toString('utf8')) as Record<string, unknown>;
}

export type ThrowawaySigner = {
  key: PluginPublicKey;
  /** Signs `payload` under the domain of `domainOf` (defaults to `payload.kind`). */
  sign: (payload: Record<string, unknown>, opts?: { domainOf?: MarketplaceDocumentKind; seq?: unknown; expires?: unknown }) => string;
};

export function throwawaySigner(keyId = 'timon-marketplace-throwaway'): ThrowawaySigner {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    key: { keyId, publicKey: publicKey.export({ type: 'spki', format: 'pem' }).toString(), marketplace: true },
    sign: (payload, opts = {}) => signWith(privateKey, keyId, payload, opts),
  };
}

function signWith(
  privateKey: KeyObject,
  keyId: string,
  payload: Record<string, unknown>,
  opts: { domainOf?: MarketplaceDocumentKind; seq?: unknown; expires?: unknown },
): string {
  const bytes = Buffer.from(JSON.stringify(payload), 'utf8');
  const domain = SIGNATURE_DOMAINS[opts.domainOf ?? (payload.kind as MarketplaceDocumentKind)];
  const sig = sign(null, Buffer.concat([Buffer.from(domain, 'utf8'), bytes]), privateKey).toString('base64');
  return JSON.stringify({
    payload: bytes.toString('base64'),
    signature: { alg: 'ed25519', keyId, sig },
    seq: 'seq' in opts ? opts.seq : payload.seq,
    expires: 'expires' in opts ? opts.expires : payload.expiresAt,
  });
}

/** A valid revocation list payload, `seq` and dates overridable. */
export function revocationsPayload(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema: 1,
    kind: 'revocations',
    seq: 7,
    generatedAt: '2026-12-11T00:00:00Z',
    expiresAt: '2026-12-18T00:00:00Z',
    entries: [],
    ...over,
  };
}
