/**
 * How much of Timon's own preamble a mission is launched with.
 *
 * The standard preamble (runtime contract, tool tables, memory and asking
 * rules, backend block) costs thousands of tokens at every turn. A small,
 * well-framed job does not need most of it, so a launch may ask for less:
 *
 *  - `full`: today's preamble. The default, and what an absent value means.
 *  - `minimal`: a compact safety core instead of the full text. It keeps the
 *    rules that bind whatever the job is (permissions, never start a process
 *    that does not end, temporary files, native edit tools, act by default and
 *    never ask where nobody answers) and the backend block that states the
 *    permission level. The user's global instructions (language included), the
 *    role, the agent's prompt, skills and memory are untouched.
 *  - `none`: neither the preamble nor the backend block. Only the caller who
 *    may already rewrite the agent's system prompt may ask for it: it leaves
 *    the permissions out of the prompt, which only changes what the model is
 *    told, never what the mission is allowed to do (the permission mode, the
 *    fence and the tool grants do not read the prompt).
 *
 * The mode is stored on the mission row and read at every turn, so a resume,
 * a relaunch after a permission answer or a quota fallback keeps it.
 */
import type { Request } from 'express';
import { z } from 'zod';
import { promptRewriteRefusal } from './users/privileged-overrides.js';
import { requestHasPermission } from './users/identity.js';

export const PREAMBLE_MODES = ['full', 'minimal', 'none'] as const;
export type PreambleMode = (typeof PREAMBLE_MODES)[number];

/** The mode a launch that names none runs with. */
export const DEFAULT_PREAMBLE_MODE: PreambleMode = 'full';

/** Strict: an unknown value is a 400, never a silent fall back on `full`. */
export const PreambleModeSchema = z.enum(PREAMBLE_MODES);

/** What a request body may carry: absent or null means "the default". */
export const OptionalPreambleModeSchema = PreambleModeSchema.nullable().optional();

/** The mode a stored value means: anything unknown reads as the default. */
export function storedPreambleMode(value: string | null | undefined): PreambleMode {
  const parsed = PreambleModeSchema.safeParse(value);
  return parsed.success ? parsed.data : DEFAULT_PREAMBLE_MODE;
}

/** `null` when the stored value is the default, so a row only carries a deviation. */
export function preambleToStore(mode: PreambleMode | null | undefined): PreambleMode | null {
  return mode && mode !== DEFAULT_PREAMBLE_MODE ? mode : null;
}

/** The refusal text of `parsePreambleMode`, shaped like the other body refusals. */
export function preambleInvalidMessage(): string {
  return `preamble must be one of ${PREAMBLE_MODES.map((m) => `"${m}"`).join(', ')}`;
}

/** The mode a raw field means, or the 400 text. Absent and null are the default. */
export function parsePreambleMode(raw: unknown): { ok: true; value: PreambleMode | undefined } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, value: undefined };
  const parsed = PreambleModeSchema.safeParse(raw);
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false, error: preambleInvalidMessage() };
}

/**
 * Why `mode` is refused for the agent `target`, or `null`. `full` and
 * `minimal` only ever add what a safety rule says: anyone who may launch the
 * agent may ask for them. `none` removes the permission and process rules from
 * the prompt, so it is the caller who may already set that agent's system
 * prompt (`agents:manage`, and the prompt-rewrite guard: an agent's token only
 * on itself or an agent it orchestrates that runs no higher) or nobody.
 */
export function preambleRefusal(req: Request, mode: PreambleMode | null | undefined, target: string): string | null {
  if (mode !== 'none') return null;
  // No identity at all is the open first-run API, as in `rejectIfDenied`. The prompt-rewrite guard
  // below still binds a mission token, a superadmin's included.
  if (req.auth && !requestHasPermission(req, 'agents:manage')) {
    return 'preamble "none" needs the agents:manage permission, the one that sets an agent\'s system prompt';
  }
  const rewrite = promptRewriteRefusal(req, target);
  return rewrite ? `preamble "none" is refused: ${rewrite}` : null;
}
