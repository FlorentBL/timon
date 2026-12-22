/**
 * "Open with the system application" for the file preview (Excel for an
 * `.xlsx`). Only the desktop app can do it: the file is on the daemon's
 * machine and a browser cannot launch anything there, nor on its own
 * computer. The page hands the desktop shell an agent and a path inside its
 * folder, never a filesystem path; the shell asks the daemon and opens what
 * it answers (`desktop/src/open-file.ts`).
 */
import { desktopBridge } from '@/lib/desktop';

/** Mirrors `OpenFileOutcome` in `desktop/src/open-file.ts`. */
export type OpenFileOutcome =
  | { status: 'opened' }
  | { status: 'remote' }
  | { status: 'failed'; message: string | null };

type OpenBridge = {
  openFile?: (request: { agentId: string; path: string }) => Promise<unknown>;
} | null;

/** Whether the action may be offered at all: a desktop app recent enough, and a file of the agent's folder. */
export function canOpenWithSystemApp(bridge: OpenBridge = desktopBridge(), external = false): boolean {
  return !external && typeof bridge?.openFile === 'function';
}

function outcomeOf(value: unknown): OpenFileOutcome {
  const v = (value && typeof value === 'object' ? value : {}) as { status?: unknown; message?: unknown };
  if (v.status === 'opened') return { status: 'opened' };
  if (v.status === 'remote') return { status: 'remote' };
  return { status: 'failed', message: typeof v.message === 'string' ? v.message : null };
}

export async function openWithSystemApp(opts: { agentId: string; path: string; bridge?: OpenBridge }): Promise<OpenFileOutcome> {
  const bridge = opts.bridge === undefined ? desktopBridge() : opts.bridge;
  if (typeof bridge?.openFile !== 'function') return { status: 'failed', message: null };
  try {
    return outcomeOf(await bridge.openFile({ agentId: opts.agentId, path: opts.path }));
  } catch (err) {
    return { status: 'failed', message: err instanceof Error ? err.message : String(err) };
  }
}
