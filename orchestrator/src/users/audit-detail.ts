/**
 * What an audit line may carry beyond its action and target: the operation it
 * belongs to, and what changed (`before` / `after`).
 *
 * Why it exists: an administrative gesture of the account provider runs as
 * several writes in two databases (the core's accounts, the plugin's
 * directory). Without an id shared by its lines, nobody can tell which writes
 * belong together, nor whether an interrupted gesture finished; without the
 * values, a rights change shows only that something changed.
 *
 * Never a secret: the audit log is read by every superadmin and copied into
 * backups. A field whose name says secret (password, token, code, hash…) is
 * refused whole, and values are short scalars or short lists of ids, so a
 * credential has no room to hide in a free-text blob. What the core cannot
 * check (a secret stored under an innocent name) is the writer's duty,
 * documented in the contract.
 */
import { z } from 'zod';

/** Same alphabet as an id a plugin keeps: a UUID, `inv_…`, `op:2026-12-14:…`. */
export const AUDIT_OPERATION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
export const AUDIT_DETAIL_KEYS_MAX = 32;
export const AUDIT_DETAIL_TEXT_MAX = 200;
export const AUDIT_DETAIL_LIST_MAX = 100;
/** Ceiling of the stored JSON: one line stays a line, not a dump. */
export const AUDIT_DETAIL_BYTES_MAX = 8 * 1024;

const KEY_RE = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;

/**
 * Words that name a secret, compared against the words of a key
 * (`newPassword` → `new`, `password`), not as substrings: `footprint` holds
 * `otp` and is not one.
 */
const SECRET_WORDS = new Set([
  'password', 'passwd', 'passphrase', 'pwd', 'pin', 'otp', 'code', 'token', 'tokens', 'secret', 'secrets',
  'hash', 'salt', 'cookie', 'cookies', 'credential', 'credentials', 'apikey', 'key', 'keys',
]);

function keyWords(key: string): string[] {
  return key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

/** A key that names a secret, whatever its case or separators. */
export function auditKeyNamesSecret(key: string): boolean {
  const words = keyWords(key);
  return words.some((word) => SECRET_WORDS.has(word)) || SECRET_WORDS.has(words.join(''));
}

const Scalar = z.union([z.string().max(AUDIT_DETAIL_TEXT_MAX), z.number().finite(), z.boolean(), z.null()]);
const Value = z.union([Scalar, z.array(z.string().max(AUDIT_DETAIL_TEXT_MAX)).max(AUDIT_DETAIL_LIST_MAX)]);
export type AuditValue = z.infer<typeof Value>;
export type AuditValues = Record<string, AuditValue>;

const Values = z.record(z.string(), Value).superRefine((record, ctx) => {
  const keys = Object.keys(record);
  if (keys.length > AUDIT_DETAIL_KEYS_MAX) {
    ctx.addIssue({ code: 'custom', message: `at most ${AUDIT_DETAIL_KEYS_MAX} fields` });
  }
  for (const key of keys) {
    if (!KEY_RE.test(key)) ctx.addIssue({ code: 'custom', message: `field \`${key.slice(0, 64)}\` is not a plain name` });
    else if (auditKeyNamesSecret(key)) ctx.addIssue({ code: 'custom', message: `field \`${key}\` names a secret: an audit line never holds one` });
  }
});

export const AuditOperationId = z.string().regex(AUDIT_OPERATION_ID_RE, 'an operation id is 1 to 64 letters, digits, `.`, `_`, `:` or `-`');

export const AuditDetailInput = z.object({
  operationId: AuditOperationId.optional(),
  before: Values.optional(),
  after: Values.optional(),
}).strict();
export type AuditDetailInput = z.infer<typeof AuditDetailInput>;

export class AuditDetailError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AuditDetailError';
  }
}

/** The stored form: `null` when there is no change to keep. */
export function encodeAuditDetail(before: AuditValues | undefined, after: AuditValues | undefined): string | null {
  if (!before && !after) return null;
  const text = JSON.stringify({ ...(before ? { before } : {}), ...(after ? { after } : {}) });
  if (Buffer.byteLength(text, 'utf8') > AUDIT_DETAIL_BYTES_MAX) {
    throw new AuditDetailError(`the change recorded is larger than ${AUDIT_DETAIL_BYTES_MAX} bytes`);
  }
  return text;
}

/** Validates what a caller hands in; the message names the first problem, never a value. */
export function parseAuditDetail(input: unknown): AuditDetailInput {
  const parsed = AuditDetailInput.safeParse(input ?? {});
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path.length ? `${issue.path.join('.')}: ` : '';
    throw new AuditDetailError(`${where}${issue?.message ?? 'invalid audit detail'}`);
  }
  return parsed.data;
}

/** Reads a stored detail back; a damaged row reads as no detail rather than failing a whole listing. */
export function decodeAuditDetail(text: string | null): { before?: AuditValues; after?: AuditValues } {
  if (!text) return {};
  try {
    const value = JSON.parse(text) as { before?: unknown; after?: unknown };
    const out: { before?: AuditValues; after?: AuditValues } = {};
    const before = Values.safeParse(value.before);
    const after = Values.safeParse(value.after);
    if (value.before !== undefined && before.success) out.before = before.data;
    if (value.after !== undefined && after.success) out.after = after.data;
    return out;
  } catch {
    return {};
  }
}
