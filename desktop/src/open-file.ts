import { posix, win32 } from 'node:path';

export const OPEN_FILE_CHANNEL = 'timon:open-file';

const MAX_PATH_LENGTH = 4096;
const MAX_AGENT_LENGTH = 200;

/**
 * The documents the file preview shows. `shell.openPath` runs a file with the
 * handler its extension names, so anything else (`.exe`, `.bat`, `.lnk`,
 * `.command`, a macOS bundle) is refused whatever the daemon answered. Same
 * list as `DESKTOP_OPEN_EXTENSIONS` in `orchestrator/src/files.ts` (the two
 * packages are independent).
 */
const OPENABLE_EXTENSIONS: ReadonlySet<string> = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'avif',
  'mp4', 'm4v', 'mov', 'webm', 'ogv',
  'pdf', 'docx', 'xlsx', 'pptx',
]);

/** What the renderer is told; mirrors `OpenFileOutcome` in `app/src/lib/open-file.ts`. */
export type OpenFileOutcome =
  | { status: 'opened' }
  /** The window shows another machine: its files are not on this computer. */
  | { status: 'remote' }
  | { status: 'failed'; message: string | null };

export type OpenFileDeps = {
  platform: NodeJS.Platform;
  /** False when the calling page drives another machine than this computer. */
  localPage: boolean;
  /** The app's desktop-open route, called by this process with the user's
   *  session. `body` is null when the reply is not JSON. */
  callRoute: (agentId: string, path: string) => Promise<{ status: number; body: unknown }>;
  /** `null` when the path does not exist. */
  stat: (path: string) => { isFile(): boolean } | null;
  /** Electron's `shell.openPath`: resolves with an error message, '' on success. */
  openPath: (path: string) => Promise<string>;
};

type RouteReply = { kind?: unknown; absolutePath?: unknown; error?: unknown };

/**
 * "Open with the system application" for the file preview (Excel for an
 * `.xlsx`). Same trust model as `revealEntry`: the renderer names an agent and
 * a path inside its folder, this process asks the daemon with the user's
 * session, and opens only the absolute path the daemon answers, after checking
 * it again here (a local absolute path, a regular file, a document extension).
 */
export async function openEntryWithApp(
  sender: { isWindow: boolean; isMainFrame: boolean; url: string },
  uiOrigin: string,
  input: unknown,
  deps: OpenFileDeps,
): Promise<OpenFileOutcome> {
  let trusted = false;
  try {
    trusted = sender.isWindow && sender.isMainFrame
      && new URL(sender.url).origin === new URL(uiOrigin).origin;
  } catch { /* Reject malformed or missing frame URLs. */ }
  if (!trusted) throw new Error('Opening a file is only available from Timon.');

  const { agentId, path } = (input && typeof input === 'object' ? input : {}) as { agentId?: unknown; path?: unknown };
  if (
    typeof agentId !== 'string' || agentId.length === 0 || agentId.length > MAX_AGENT_LENGTH
    || typeof path !== 'string' || path.length === 0 || path.length > MAX_PATH_LENGTH
    || agentId.includes('\0') || path.includes('\0')
  ) {
    throw new Error('Invalid path.');
  }
  // A path another machine answers names a file over there, not here.
  if (!deps.localPage) return { status: 'remote' };

  let reply: { status: number; body: unknown };
  try {
    reply = await deps.callRoute(agentId, path);
  } catch (err) {
    return { status: 'failed', message: err instanceof Error ? err.message : String(err) };
  }
  const body = (reply.body && typeof reply.body === 'object' ? reply.body : {}) as RouteReply;
  if (reply.status < 200 || reply.status >= 300) {
    return { status: 'failed', message: typeof body.error === 'string' ? body.error : null };
  }
  if (body.kind !== 'client' || typeof body.absolutePath !== 'string') return { status: 'failed', message: null };
  return openLocalFile(body.absolutePath, deps);
}

async function openLocalFile(path: string, deps: OpenFileDeps): Promise<OpenFileOutcome> {
  const flavor = deps.platform === 'win32' ? win32 : posix;
  if (path.length > MAX_PATH_LENGTH || path.includes('\0') || !flavor.isAbsolute(path)) {
    return { status: 'failed', message: 'Invalid path.' };
  }
  // `\\host\share` and `\\?\…` make Windows authenticate against a remote
  // machine (credential leak); a local agent folder is never one of them.
  if (deps.platform === 'win32' && /^[\\/]{2}/.test(path)) return { status: 'failed', message: 'Invalid path.' };
  if (!OPENABLE_EXTENSIONS.has(flavor.extname(path).slice(1).toLowerCase())) {
    return { status: 'failed', message: 'This file cannot be opened with a system application.' };
  }
  // A directory named `x.pdf` (a macOS bundle among others) is never launched.
  const stat = deps.stat(path);
  if (!stat?.isFile()) return { status: 'failed', message: 'File not found.' };
  const failure = await deps.openPath(path);
  return failure ? { status: 'failed', message: failure } : { status: 'opened' };
}
