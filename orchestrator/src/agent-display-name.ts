/**
 * The rule an agent's display name follows, and how an agent is labelled.
 *
 * An agent has two names. Its name is its identifier and its folder under
 * `agents/` (`agent-name.ts`): routes, missions, messages and `reports_to`
 * use it, and it follows a strict rule. Its display name is free text a person
 * reads: capitals, spaces, punctuation, emoji, any script. It is optional and
 * not unique; two agents may show the same one, their identifiers tell them
 * apart.
 *
 * Source of truth: `orchestrator/src/agent-display-name.ts`.
 * `app/src/lib/agent-display-name-rule.ts` is a verbatim copy (independent
 * packages, as for `agent-name.ts`); a parity test compares it to this file.
 * Pure: no Node API, the web client runs it in the browser.
 */

/** In code points, so an emoji counts for what it is made of and nothing depends on the ICU version. */
export const AGENT_DISPLAY_NAME_MAX = 64;

/**
 * Control characters (a line break or a tab would break every one-line label)
 * and the line and paragraph separators.
 */
const CONTROL_RE = /[\p{Cc}\p{Zl}\p{Zp}]/u;

/**
 * Bidirectional formatting: marks, embeddings, overrides and isolates. They
 * reorder the text around them, so a name could rewrite the sentence it is
 * quoted in. Right-to-left scripts need none of them to read correctly.
 */
const BIDI_RE = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u;

/** Half of a surrogate pair on its own: in Unicode mode a whole pair is one code point and does not match. */
const LONE_SURROGATE_RE = /\p{Cs}/u;

/** At least one character somebody can see: a name of joiners and spaces would show as nothing. */
const VISIBLE_RE = /[\p{L}\p{N}\p{P}\p{S}]/u;

export type AgentDisplayNameRefusal = 'not_text' | 'control' | 'bidi' | 'invisible' | 'too_long' | 'malformed';

export type AgentDisplayNameCheck =
  | { ok: true; value: string | null }
  | { ok: false; reason: AgentDisplayNameRefusal };

/** NFC, like the identifier (macOS input may arrive decomposed), without the spaces around it. */
export function normalizeAgentDisplayName(raw: string): string {
  return raw.normalize('NFC').trim();
}

/**
 * What a write of the display name gives. `null`, `undefined` or a blank text
 * clears it (`value: null`): the agent shows its identifier again.
 */
export function checkAgentDisplayName(input: unknown): AgentDisplayNameCheck {
  if (input === null || input === undefined) return { ok: true, value: null };
  if (typeof input !== 'string') return { ok: false, reason: 'not_text' };
  // A lone surrogate cannot be stored as UTF-8: the file would read back as another name.
  if (LONE_SURROGATE_RE.test(input)) return { ok: false, reason: 'malformed' };
  const value = normalizeAgentDisplayName(input);
  if (value === '') return { ok: true, value: null };
  if (CONTROL_RE.test(value)) return { ok: false, reason: 'control' };
  if (BIDI_RE.test(value)) return { ok: false, reason: 'bidi' };
  if (!VISIBLE_RE.test(value)) return { ok: false, reason: 'invisible' };
  if ([...value].length > AGENT_DISPLAY_NAME_MAX) return { ok: false, reason: 'too_long' };
  return { ok: true, value };
}

const REFUSALS: Record<AgentDisplayNameRefusal, string> = {
  not_text: 'display_name must be text, or null to clear it',
  malformed: 'display_name holds a broken character',
  control: 'display_name must fit on one line, without control characters',
  bidi: 'display_name must not hold bidirectional formatting characters',
  invisible: 'display_name must hold at least one visible character',
  too_long: `display_name is too long (${AGENT_DISPLAY_NAME_MAX} characters at most)`,
};

/** The sentence a refusal is answered with. */
export function agentDisplayNameRefusal(reason: AgentDisplayNameRefusal): string {
  return REFUSALS[reason];
}

/** The display name to store, or null to clear it. Throws the refusal's sentence. */
export function parseAgentDisplayName(input: unknown): string | null {
  const check = checkAgentDisplayName(input);
  if (!check.ok) throw new Error(agentDisplayNameRefusal(check.reason));
  return check.value;
}

/** A stored value read back: one edited by hand that fails the rule reads as none. */
export function readAgentDisplayName(stored: unknown): string | null {
  const check = checkAgentDisplayName(stored);
  return check.ok ? check.value : null;
}

/**
 * How an agent is named to a person: its display name, else its identifier.
 * The single place that decides it, so no screen writes its own `??`.
 */
export function agentLabel(agent: { name: string; display_name?: string | null }): string {
  return readAgentDisplayName(agent.display_name) ?? agent.name;
}
