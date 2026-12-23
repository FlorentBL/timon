/**
 * Verification of the marketplace's signed documents: the catalog index and
 * the revocation list. The reader's algorithm of the site's contract
 * (PRD-MARKETPLACE §4.4, reference `verifyDocument()` on the site), applied
 * in the same order:
 *
 *   1. envelope shape;
 *   2. `signature.keyId` known to the local registry (a marketplace key, not
 *      expired, not revoked by the revocation list already accepted);
 *   3. Ed25519 over `domain || base64decode(payload)`;
 *   4. payload JSON, the expected `kind`, the schema (unknown fields ignored);
 *   5. envelope `seq` / `expires` equal to the signed `seq` / `expiresAt`;
 *   6. `seq` lower than the last accepted for this kind: replay, refused;
 *      equal: the same document;
 *   7. `expiresAt` past: a warning, never a refusal (CDC §11: the last known
 *      state stays applied).
 *
 * Same discipline as `signature.ts`: the signature is checked before a byte
 * of the payload is parsed, and no message quotes key material or a value
 * from the document beyond its identifiers. `node:crypto` and zod only.
 */
import { verify } from 'node:crypto';
import type { PluginPublicKey } from '../pubkey.js';
import {
  SIGNATURE_DOMAINS,
  SignedEnvelopeSchema,
  describeIssue,
  payloadSchema,
  type MarketplaceDocumentKind,
  type PayloadOf,
} from './contract.js';

/** Far above a real catalog (10 000 plugins) or list (50 000 entries), far below what a hostile mirror could stream. */
export const MAX_DOCUMENT_BYTES = 32 * 1024 * 1024;

export type VerifyFailure =
  | 'too_large'
  | 'malformed'
  | 'unknown_key'
  | 'expired_key'
  | 'revoked_key'
  | 'bad_signature'
  | 'invalid_payload'
  | 'wrong_kind'
  | 'envelope_mismatch'
  | 'replay';

export type VerifiedDocument<K extends MarketplaceDocumentKind> = {
  ok: true;
  kind: K;
  payload: PayloadOf<K>;
  keyId: string;
  /** Past its `expiresAt`: still applied, the caller warns. */
  expired: boolean;
};

export type VerifyResult<K extends MarketplaceDocumentKind> =
  | VerifiedDocument<K>
  | { ok: false; reason: VerifyFailure; message: string };

export type VerifyOptions = {
  /** The marketplace keys of the registry (`marketplaceKeys()`); entries without `marketplace: true` are ignored. */
  keys: readonly PluginPublicKey[];
  now?: Date;
  /** Highest `seq` already accepted for this kind. */
  lastSeq?: number | null;
  /** Key ids a `signing-key` revocation already accepted names: their documents are refused. */
  revokedKeyIds?: ReadonlySet<string>;
};

/** The marketplace keys of a registry: those flagged `marketplace: true`. */
export function marketplaceKeys(keys: readonly PluginPublicKey[]): PluginPublicKey[] {
  return keys.filter((key) => key.marketplace === true);
}

/** The bytes covered by the signature: the domain of the kind, then the payload bytes. */
export function signedBytes(kind: MarketplaceDocumentKind, payloadBytes: Buffer): Buffer {
  return Buffer.concat([Buffer.from(SIGNATURE_DOMAINS[kind], 'utf8'), payloadBytes]);
}

function failure<K extends MarketplaceDocumentKind>(reason: VerifyFailure, message: string): VerifyResult<K> {
  return { ok: false, reason, message };
}

/**
 * `input` is the raw body (string or bytes) as served, or an already parsed
 * object. Every refusal is a result, never a throw.
 */
export function verifyMarketplaceDocument<K extends MarketplaceDocumentKind>(
  kind: K,
  input: string | Buffer | unknown,
  options: VerifyOptions,
): VerifyResult<K> {
  const now = options.now ?? new Date();
  let envelope: unknown = input;
  if (typeof input === 'string' || Buffer.isBuffer(input)) {
    const size = typeof input === 'string' ? Buffer.byteLength(input, 'utf8') : input.length;
    if (size > MAX_DOCUMENT_BYTES) return failure('too_large', `${kind} is larger than ${MAX_DOCUMENT_BYTES} bytes`);
    try {
      envelope = JSON.parse(input.toString()) as unknown;
    } catch {
      return failure('malformed', `${kind} envelope is not JSON`);
    }
  }

  // 1. Envelope.
  const shape = SignedEnvelopeSchema.safeParse(envelope);
  if (!shape.success) return failure('malformed', `${kind} envelope: ${describeIssue(shape.error)}`);
  const { payload, signature, seq, expires } = shape.data;

  // 2. Known, live, unrevoked marketplace key.
  const key = marketplaceKeys(options.keys).find((candidate) => candidate.keyId === signature.keyId);
  if (!key) return failure('unknown_key', `${kind} is signed by an unknown key ${signature.keyId}`);
  if (key.expiresAt !== undefined) {
    const expiry = Date.parse(key.expiresAt);
    if (!Number.isFinite(expiry) || expiry <= now.getTime()) {
      return failure('expired_key', `${kind} is signed by the expired key ${signature.keyId}`);
    }
  }
  if (options.revokedKeyIds?.has(signature.keyId)) {
    return failure('revoked_key', `${kind} is signed by the revoked key ${signature.keyId}`);
  }

  // 3. Signature over domain || bytes, before any parsing of the bytes.
  const bytes = Buffer.from(payload, 'base64');
  let valid = false;
  try {
    valid = verify(null, signedBytes(kind, bytes), key.publicKey, Buffer.from(signature.sig, 'base64'));
  } catch {
    valid = false;
  }
  if (!valid) return failure('bad_signature', `${kind} signature does not verify with key ${signature.keyId}`);

  // 4. Payload.
  let json: unknown;
  try {
    json = JSON.parse(bytes.toString('utf8')) as unknown;
  } catch {
    return failure('invalid_payload', `${kind} payload is not JSON`);
  }
  const declared = typeof json === 'object' && json !== null ? (json as { kind?: unknown }).kind : undefined;
  if (declared !== kind) return failure('wrong_kind', `payload is not a ${kind}`);
  const parsed = payloadSchema(kind).safeParse(json);
  if (!parsed.success) return failure('invalid_payload', `${kind} payload: ${describeIssue(parsed.error)}`);
  const doc = parsed.data;

  // 5. The unsigned copies must repeat the signed values.
  if (doc.seq !== seq || doc.expiresAt !== expires) {
    return failure('envelope_mismatch', `${kind} envelope seq/expires differ from the signed payload`);
  }

  // 6. Replay.
  if (options.lastSeq != null && doc.seq < options.lastSeq) {
    return failure('replay', `${kind} seq ${doc.seq} is lower than the last accepted ${options.lastSeq}`);
  }

  // 7. Expiry warns, never refuses.
  return { ok: true, kind, payload: doc, keyId: signature.keyId, expired: Date.parse(doc.expiresAt) <= now.getTime() };
}
