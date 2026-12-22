/**
 * Size bound for the hook events the Claude CLI streams (`system` events whose
 * subtype is `hook_started`, `hook_progress` or `hook_response`). A
 * `SessionStart` hook that prints a large file reports it again on every
 * session start, resume and compaction, in `stdout`, `output` and each
 * progress snapshot: one 1.6 MB hook filled 6 GB of the events table (#471).
 * The text is cut before it is stored; the mark says how much was dropped.
 */

const HOOK_TEXT_FIELDS = ['stdout', 'stderr', 'output'] as const;

export function isHookEvent(type: string, payload: unknown): payload is Record<string, unknown> {
  if (type !== 'system' || !payload || typeof payload !== 'object') return false;
  const subtype = (payload as { subtype?: unknown }).subtype;
  return typeof subtype === 'string' && subtype.startsWith('hook_');
}

/** `text` cut to at most `maxBytes` of UTF-8, never inside a character. */
function cutUtf8(text: string, maxBytes: number): string {
  const buf = Buffer.from(text, 'utf8');
  if (buf.length <= maxBytes) return text;
  let end = maxBytes;
  // A continuation byte (10xxxxxx) means the cut landed inside a character.
  while (end > 0 && ((buf[end] ?? 0) & 0xc0) === 0x80) end--;
  return buf.subarray(0, end).toString('utf8');
}

/**
 * A hook event as it is stored: each text field cut to `maxBytes`, with a
 * readable marker at the cut, and `timon_truncated` giving the original size
 * of every field that was cut. A hook reports the same text in `output` and in
 * `stdout` (+ `stderr`): the copy is dropped, since the one kept says it all.
 * Anything that is not a hook event, or fits, comes back as is.
 */
export function boundHookEvent(type: string, payload: unknown, maxBytes: number): unknown {
  if (!isHookEvent(type, payload)) return payload;
  const limit = Math.max(64, Math.floor(maxBytes));
  const next: Record<string, unknown> = { ...payload };
  const cut: Record<string, number> = {};
  let changed = false;

  const stdout = typeof next.stdout === 'string' ? next.stdout : '';
  const stderr = typeof next.stderr === 'string' ? next.stderr : '';
  if (typeof next.output === 'string' && next.output.length > 0
    && (next.output === stdout || next.output === stdout + stderr || next.output === `${stdout}\n${stderr}`)) {
    delete next.output;
    changed = true;
  }

  for (const field of HOOK_TEXT_FIELDS) {
    const value = next[field];
    if (typeof value !== 'string') continue;
    const size = Buffer.byteLength(value, 'utf8');
    if (size <= limit) continue;
    next[field] = `${cutUtf8(value, limit)}\n… [truncated by Timon: ${size - limit} of ${size} bytes dropped]`;
    cut[field] = size;
    changed = true;
  }
  if (Object.keys(cut).length > 0) next.timon_truncated = cut;
  return changed ? next : payload;
}
