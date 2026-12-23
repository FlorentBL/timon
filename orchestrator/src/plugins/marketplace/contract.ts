/**
 * The marketplace contract v1, reader side: the catalog index and the
 * revocation list the site signs (`docs/MARKETPLACE-CDC.md` §6.5, §7.2; the
 * site's PRD-MARKETPLACE §4 is the reference, its `contract.ts` the producer).
 *
 * The site cannot be imported here (another repository), so its schemas are
 * mirrored in zod with one deliberate difference: the producer is strict,
 * the reader ignores unknown fields (`z.object` strips them), so an additive
 * change on the site (`schema` stays 1) never makes an older daemon refuse a
 * document. The fixtures under `fixtures/` are the site's own, signed with its
 * TEST key, and `envelope.test.ts` reads them: a drift shows there.
 *
 * Pure: zod only, no file, no network, no clock.
 */
import { z } from 'zod';

export const MARKETPLACE_SCHEMA = 1;

/** The bytes signed are `domain || payload bytes`: a revocation list is never accepted as an index, nor the reverse. */
export const SIGNATURE_DOMAINS = {
  'catalog-index': 'timon-marketplace-index-v1\0',
  revocations: 'timon-marketplace-revocations-v1\0',
} as const;
export type MarketplaceDocumentKind = keyof typeof SIGNATURE_DOMAINS;
export const MARKETPLACE_DOCUMENT_KINDS = Object.keys(SIGNATURE_DOMAINS) as MarketplaceDocumentKind[];

/** Longest validity the site gives a document (`expiresAt - generatedAt`). */
export const MAX_VALIDITY_DAYS = 7;
const DAY_MS = 86_400_000;

/** The daemon's plugin id grammar (`manifest.ts`). */
const PLUGIN_ID = /^[a-z0-9-]{3,40}$/;
const PUBLISHER_HANDLE = /^[a-z0-9-]{3,39}$/;
const KEY_ID = /^[a-z0-9][a-z0-9._-]{2,63}$/;
const SHA256_HEX = /^[a-f0-9]{64}$/;
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
/** `x.y.z` or `x.y.z-beta.N`: the only pre-release the marketplace takes. */
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-beta\.(0|[1-9]\d*))?$/;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const ONE_LINE = /^[^\u0000-\u001f\u007f]+$/;

export const CHANNELS = ['stable', 'beta'] as const;
export type MarketplaceChannel = (typeof CHANNELS)[number];
export const TRUST_LEVELS = ['official', 'verified', 'community'] as const;
export const PLUGIN_ACCESS = ['free', 'pro'] as const;
export const REVOCATION_REASONS = ['malware', 'security', 'policy', 'legal', 'key-compromise', 'other'] as const;
export type RevocationReason = (typeof REVOCATION_REASONS)[number];

export function isMarketplaceVersion(value: string): boolean {
  return SEMVER.test(value);
}

/** `1.2.0-beta.3` is on `beta`, `1.2.0` on `stable`. */
export function channelOf(version: string): MarketplaceChannel {
  return version.includes('-beta.') ? 'beta' : 'stable';
}

function isHttpsUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && url.hostname !== '';
  } catch {
    return false;
  }
}

const IsoDate = z.string().regex(ISO_UTC, 'must be an ISO 8601 UTC date').refine((value) => !Number.isNaN(Date.parse(value)), 'must be a real date');
const PluginId = z.string().regex(PLUGIN_ID, 'is not a plugin id');
const Version = z.string().max(64).regex(SEMVER, 'must be x.y.z or x.y.z-beta.N');
const Sha256 = z.string().regex(SHA256_HEX, 'must be 64 lowercase hex characters');
export const KeyId = z.string().regex(KEY_ID, 'is not a key id');
const OneLine = (max: number) => z.string().max(max).regex(ONE_LINE, 'must be one line of plain text');

// ---------------------------------------------------------------------------
// Envelope
// ---------------------------------------------------------------------------

/**
 * `payload` is the base64 of the exact JSON bytes signed. `seq` and `expires`
 * repeat the signed `payload.seq` / `payload.expiresAt` for a quick refusal;
 * they are NOT signed, so the reader refuses an envelope where they differ.
 */
export const SignedEnvelopeSchema = z.object({
  payload: z.string().min(1).regex(BASE64, 'must be base64').refine((value) => value.length % 4 === 0, 'must be padded base64'),
  signature: z.object({
    alg: z.literal('ed25519'),
    keyId: KeyId,
    sig: z.string().regex(/^[A-Za-z0-9+/]{86}==$/, 'must be a base64 Ed25519 signature'),
  }),
  seq: z.number().int().positive(),
  expires: IsoDate,
});
export type SignedEnvelope = z.infer<typeof SignedEnvelopeSchema>;

function signedDocument<K extends MarketplaceDocumentKind>(kind: K) {
  return {
    schema: z.literal(MARKETPLACE_SCHEMA),
    kind: z.literal(kind),
    seq: z.number().int().positive(),
    generatedAt: IsoDate,
    expiresAt: IsoDate,
  };
}

function checkValidity(doc: { generatedAt: string; expiresAt: string }, ctx: z.RefinementCtx): void {
  const generated = Date.parse(doc.generatedAt);
  const expires = Date.parse(doc.expiresAt);
  if (generated >= expires) ctx.addIssue({ code: 'custom', path: ['expiresAt'], message: 'must follow generatedAt' });
  if (expires - generated > MAX_VALIDITY_DAYS * DAY_MS) {
    ctx.addIssue({ code: 'custom', path: ['expiresAt'], message: `must be at most ${MAX_VALIDITY_DAYS} days after generatedAt` });
  }
}

// ---------------------------------------------------------------------------
// Catalog index
// ---------------------------------------------------------------------------

export const IndexVersionSchema = z.object({
  version: Version,
  channel: z.enum(CHANNELS),
  /** SHA-256 of the distributed `.tgz`, compared before staging. */
  sha256: Sha256,
  size: z.number().int().positive(),
  // The host is the site's to check: an enterprise catalog serves its own (CDC F-APP-3).
  url: z.string().max(2048).refine(isHttpsUrl, 'must be an https URL without credentials'),
  /** `SIGNATURE.hash` of the package: survives extraction. */
  contentHash: Sha256,
  /** `SIGNATURE.keyId` of the package. */
  signatureKeyId: KeyId,
  apiVersion: z.number().int().positive(),
  engines: z.object({ node: z.string().min(1).max(64) }),
  permissions: z.array(z.string().min(1).max(128)).max(64),
  publishedAt: IsoDate,
  /** A yanked version: no new install nor update offered, existing installs keep it. */
  yanked: z.object({ at: IsoDate, reason: OneLine(280) }).nullable(),
}).superRefine((entry, ctx) => {
  if (entry.channel !== channelOf(entry.version)) ctx.addIssue({ code: 'custom', path: ['channel'], message: 'does not match the version' });
});
export type IndexVersion = z.infer<typeof IndexVersionSchema>;

export const IndexPluginSchema = z.object({
  id: PluginId,
  publisher: z.string().regex(PUBLISHER_HANDLE, 'is not a publisher handle'),
  trust: z.enum(TRUST_LEVELS),
  latest: z.object({ stable: Version.nullable(), beta: Version.nullable() }),
  /**
   * The catalog's own selection: `true`, or a rank, the lowest first. A value
   * that reads as neither is dropped, never a reason to refuse the entry.
   */
  featured: z.union([z.boolean(), z.number().int().min(0).max(1000)]).optional().catch(undefined),
  /**
   * `pro`: the archive is delivered to an active licence only; the page stays
   * public. Absent, and any value this daemon does not know, reads as free:
   * no licence token leaves, and the site still refuses what it restricts.
   */
  access: z.enum(PLUGIN_ACCESS).optional().catch(undefined),
  /** Newest first. Revoked versions are absent: they live in the revocation list. */
  versions: z.array(IndexVersionSchema).min(1),
}).superRefine((plugin, ctx) => {
  // A badge the daemon draws must not be claimed by anyone but Timon.
  if ((plugin.trust === 'official') !== (plugin.publisher === 'timon')) {
    ctx.addIssue({ code: 'custom', path: ['trust'], message: 'official is the timon publisher, and only it' });
  }
  const seen = new Set<string>();
  plugin.versions.forEach((entry, index) => {
    if (seen.has(entry.version)) ctx.addIssue({ code: 'custom', path: ['versions', index, 'version'], message: 'is listed twice' });
    seen.add(entry.version);
  });
});
export type IndexPlugin = z.infer<typeof IndexPluginSchema>;

export const CatalogIndexPayloadSchema = z.object({
  ...signedDocument('catalog-index'),
  plugins: z.array(IndexPluginSchema),
}).superRefine((doc, ctx) => {
  checkValidity(doc, ctx);
  const ids = new Set<string>();
  doc.plugins.forEach((plugin, index) => {
    if (ids.has(plugin.id)) ctx.addIssue({ code: 'custom', path: ['plugins', index, 'id'], message: 'is listed twice' });
    ids.add(plugin.id);
  });
});
export type CatalogIndexPayload = z.infer<typeof CatalogIndexPayloadSchema>;

// ---------------------------------------------------------------------------
// Revocation list
// ---------------------------------------------------------------------------

/**
 * - `plugin`: one version, or every version (`"*"`), of a plugin id;
 * - `content`: a package whose `SIGNATURE.hash` is this, wherever it came from;
 * - `archive`: a distributed `.tgz` by its SHA-256, before extraction;
 * - `publisher-key`: every package whose `SIGNATURE.publisher.keyId` is this;
 * - `signing-key`: every package whose `SIGNATURE.keyId` is this.
 */
export const RevocationTargetSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('plugin'), pluginId: PluginId, version: Version.or(z.literal('*')) }),
  z.object({ type: z.literal('content'), contentHash: Sha256 }),
  z.object({ type: z.literal('archive'), sha256: Sha256 }),
  z.object({ type: z.literal('publisher-key'), keyId: KeyId }),
  z.object({ type: z.literal('signing-key'), keyId: KeyId }),
]);
export type RevocationTarget = z.infer<typeof RevocationTargetSchema>;
export const REVOCATION_TARGET_TYPES: readonly RevocationTarget['type'][] = ['plugin', 'content', 'archive', 'publisher-key', 'signing-key'];

export const RevocationEntrySchema = z.object({
  id: z.string().regex(/^rev-[a-f0-9]{12}$/, 'must be rev- + 12 lowercase hex'),
  target: RevocationTargetSchema,
  // A reason added later on the site still revokes: it reads as `other`.
  reason: z.enum(REVOCATION_REASONS).catch('other'),
  /** Shown on the red card. Plain text, English. */
  message: OneLine(280),
  revokedAt: IsoDate,
});
export type RevocationEntry = z.infer<typeof RevocationEntrySchema>;

/**
 * Entries are parsed one by one AFTER the list itself (`revocation.ts`): an
 * entry whose target type this daemon does not know is skipped, never a
 * reason to drop the whole list, which would switch the kill switch off on
 * every older install the day the site adds a target type.
 */
export const RevocationsPayloadSchema = z.object({
  ...signedDocument('revocations'),
  entries: z.array(z.looseObject({ id: z.string() })),
}).superRefine((doc, ctx) => {
  checkValidity(doc, ctx);
  const ids = new Set<string>();
  doc.entries.forEach((entry, index) => {
    if (ids.has(entry.id)) ctx.addIssue({ code: 'custom', path: ['entries', index, 'id'], message: 'is listed twice' });
    ids.add(entry.id);
  });
});
export type RevocationsPayload = z.infer<typeof RevocationsPayloadSchema>;

export type PayloadOf<K extends MarketplaceDocumentKind> = K extends 'catalog-index' ? CatalogIndexPayload : RevocationsPayload;

const PAYLOAD_SCHEMAS: { [K in MarketplaceDocumentKind]: z.ZodType<PayloadOf<K>> } = {
  'catalog-index': CatalogIndexPayloadSchema,
  revocations: RevocationsPayloadSchema,
};

export function payloadSchema<K extends MarketplaceDocumentKind>(kind: K): z.ZodType<PayloadOf<K>> {
  // TypeScript cannot narrow a mapped type indexed by a generic key: the table above is the check.
  return PAYLOAD_SCHEMAS[kind] as z.ZodType<PayloadOf<K>>;
}

/** First issue of a zod error, `plugins.0.id is listed twice`. Never quotes a value. */
export function describeIssue(error: z.ZodError): string {
  const issue = error.issues[0];
  if (!issue) return 'is invalid';
  const where = issue.path.map(String).join('.');
  return where ? `${where} ${issue.message}` : issue.message;
}
