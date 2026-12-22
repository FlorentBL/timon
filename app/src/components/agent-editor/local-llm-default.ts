/**
 * Backends built for a locally served model. A NEW agent that picks one starts
 * with the Local LLM mode on: its lean prompt is what keeps a small model fast.
 * Only a default: the switch stays the user's, and an existing agent is never
 * flipped by choosing another backend.
 */
const LOCAL_BACKENDS: ReadonlySet<string> = new Set(['pi']);

export function isLocalBackend(backend: string | undefined): boolean {
  return !!backend && LOCAL_BACKENDS.has(backend);
}

/** The switch value after the model picker moved from `prev` to `next`. */
export function localLlmAfterPick(current: boolean, isNew: boolean, prev: string, next: string): boolean {
  if (!isNew || prev === next) return current;
  return isLocalBackend(next) ? true : isLocalBackend(prev) ? false : current;
}
