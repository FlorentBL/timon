/**
 * The display name an imported agent takes: the name it had at the source,
 * made to fit Timon's rule (one line, no bidirectional formatting, 64
 * characters at most) instead of being refused. An archive is written by
 * another tool or another version: a name slightly off the rule must not
 * cost the agent its import.
 */

/** Same limit as the daemon's rule, in code points. */
const DISPLAY_NAME_MAX = 64;

/**
 * What a one-line label cannot hold, and what would reorder the text around
 * it, with the spaces beside it: the run becomes one space, not three.
 */
const UNWANTED_RE = /(?:\s*[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]\s*)+/gu;

/** At least one character somebody can see. */
const VISIBLE_RE = /[\p{L}\p{N}\p{P}\p{S}]/u;

/**
 * `null` when nothing is left to show, or when the name is the identifier the
 * agent takes here: it would say the same thing twice.
 */
export function importedDisplayName(sourceName: string, identifier: string): string | null {
  const cleaned = sourceName.normalize('NFC').replace(UNWANTED_RE, ' ').trim();
  const shown = [...cleaned].slice(0, DISPLAY_NAME_MAX).join('').trim();
  if (!shown || !VISIBLE_RE.test(shown) || shown === identifier) return null;
  return shown;
}
