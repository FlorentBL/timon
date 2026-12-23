/**
 * Resolution of the marketplace revocation list (CDC F-UPD-6, F-UPD-7): does
 * an installed package, or an archive about to be staged, fall under one of
 * its entries, and why.
 *
 * Built from a payload `envelope.ts` already verified. Entries are parsed one
 * by one: an entry this daemon cannot read (a target type added on the site
 * later, a malformed field) is skipped and reported, the others still apply.
 * Refusing the whole list for one entry would switch the kill switch off.
 *
 * Pure: no file, no clock.
 */
import {
  RevocationEntrySchema,
  REVOCATION_TARGET_TYPES,
  describeIssue,
  type IndexVersion,
  type RevocationEntry,
  type RevocationReason,
  type RevocationTarget,
  type RevocationsPayload,
} from './contract.js';

/**
 * What is known of a package. Every field is optional: a file install has no
 * archive digest, an unsigned folder no key. A missing field matches nothing.
 */
export type RevocationSubject = {
  /** Plugin id (`timon.id` of the manifest). */
  id?: string;
  version?: string;
  /** `SIGNATURE.keyId`: the key that admitted the package (`signing-key`). */
  keyId?: string;
  /** `SIGNATURE.publisher.keyId`: the publisher's own key (`publisher-key`). */
  publisherKeyId?: string;
  /** `SIGNATURE.hash` (`content`). */
  contentHash?: string;
  /** SHA-256 of the distributed `.tgz` (`archive`). */
  archiveSha256?: string;
};

export type RevocationMatch = {
  entryId: string;
  target: RevocationTarget;
  reason: RevocationReason;
  /** Plain text for the red card, written by the site in English. */
  message: string;
  revokedAt: string;
};

export type RevocationVerdict =
  | { revoked: false }
  | (RevocationMatch & { revoked: true; matches: RevocationMatch[] });

export type SkippedRevocation = { index: number; entryId: string | null; why: string };

const NOT_REVOKED: RevocationVerdict = Object.freeze({ revoked: false });

function toMatch(entry: RevocationEntry): RevocationMatch {
  return { entryId: entry.id, target: entry.target, reason: entry.reason, message: entry.message, revokedAt: entry.revokedAt };
}

function push(map: Map<string, RevocationMatch[]>, key: string, match: RevocationMatch): void {
  const list = map.get(key);
  if (list) list.push(match);
  else map.set(key, [match]);
}

export class RevocationIndex {
  private readonly byPlugin = new Map<string, RevocationMatch[]>();
  private readonly byPluginVersion = new Map<string, RevocationMatch[]>();
  private readonly byContent = new Map<string, RevocationMatch[]>();
  private readonly byArchive = new Map<string, RevocationMatch[]>();
  private readonly byPublisherKey = new Map<string, RevocationMatch[]>();
  private readonly bySigningKey = new Map<string, RevocationMatch[]>();
  private readonly position = new Map<RevocationMatch, number>();
  /** Every entry that applies, in the order of the list. */
  readonly entries: readonly RevocationMatch[];
  /** Entries this daemon could not read, never applied. */
  readonly skipped: readonly SkippedRevocation[];

  private constructor(entries: RevocationMatch[], skipped: SkippedRevocation[]) {
    this.entries = entries;
    this.skipped = skipped;
    entries.forEach((match, index) => this.position.set(match, index));
    for (const match of entries) {
      const target = match.target;
      switch (target.type) {
        case 'plugin':
          if (target.version === '*') push(this.byPlugin, target.pluginId, match);
          else push(this.byPluginVersion, `${target.pluginId}@${target.version}`, match);
          break;
        case 'content': push(this.byContent, target.contentHash, match); break;
        case 'archive': push(this.byArchive, target.sha256, match); break;
        case 'publisher-key': push(this.byPublisherKey, target.keyId, match); break;
        case 'signing-key': push(this.bySigningKey, target.keyId, match); break;
      }
    }
  }

  static empty(): RevocationIndex {
    return new RevocationIndex([], []);
  }

  static fromPayload(payload: RevocationsPayload): RevocationIndex {
    const entries: RevocationMatch[] = [];
    const skipped: SkippedRevocation[] = [];
    payload.entries.forEach((raw, index) => {
      const parsed = RevocationEntrySchema.safeParse(raw);
      if (parsed.success) {
        entries.push(toMatch(parsed.data));
        return;
      }
      const type = (raw as { target?: { type?: unknown } }).target?.type;
      const known = typeof type === 'string' && (REVOCATION_TARGET_TYPES as readonly string[]).includes(type);
      skipped.push({
        index,
        entryId: typeof raw.id === 'string' ? raw.id.slice(0, 32) : null,
        why: known ? describeIssue(parsed.error) : 'unknown target type',
      });
    });
    return new RevocationIndex(entries, skipped);
  }

  get size(): number {
    return this.entries.length;
  }

  /** Key ids a `signing-key` entry names: what they signed is no longer trusted, documents included. */
  revokedSigningKeys(): Set<string> {
    return new Set(this.bySigningKey.keys());
  }

  /**
   * Whether `subject` falls under the list, on the five target types. The
   * first match, in the order of the list, gives the reason shown; `matches`
   * holds them all.
   */
  isRevoked(subject: RevocationSubject): RevocationVerdict {
    const lower = (value: string | undefined): string | undefined => value?.toLowerCase();
    const found: RevocationMatch[] = [];
    const add = (list: RevocationMatch[] | undefined): void => { if (list) found.push(...list); };
    if (subject.id) {
      add(this.byPlugin.get(subject.id));
      if (subject.version) add(this.byPluginVersion.get(`${subject.id}@${subject.version}`));
    }
    const content = lower(subject.contentHash);
    if (content) add(this.byContent.get(content));
    const archive = lower(subject.archiveSha256);
    if (archive) add(this.byArchive.get(archive));
    if (subject.publisherKeyId) add(this.byPublisherKey.get(subject.publisherKeyId));
    if (subject.keyId) add(this.bySigningKey.get(subject.keyId));
    if (found.length === 0) return NOT_REVOKED;
    const matches = [...new Set(found)].sort((a, b) => (this.position.get(a) ?? 0) - (this.position.get(b) ?? 0));
    const first = matches[0] as RevocationMatch;
    return { revoked: true, ...first, matches };
  }
}

/** The subject of a version of the index, to hide a revoked one before offering it. */
export function subjectOfIndexVersion(pluginId: string, entry: IndexVersion): RevocationSubject {
  return {
    id: pluginId,
    version: entry.version,
    keyId: entry.signatureKeyId,
    contentHash: entry.contentHash,
    archiveSha256: entry.sha256,
  };
}
