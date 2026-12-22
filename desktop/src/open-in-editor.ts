import { posix, win32 } from 'node:path';
import type { OpenFileOutcome } from './open-file.js';

export const OPEN_IN_EDITOR_CHANNEL = 'timon:open-in-editor';

const MAX_PATH_LENGTH = 4096;
const MAX_AGENT_LENGTH = 200;

export type OpenInEditorDeps = {
  platform: NodeJS.Platform;
  /** False when the calling page drives another machine than this computer. */
  localPage: boolean;
  /** The app's editor-target route, called by this process with the user's
   *  session. `body` is null when the reply is not JSON. */
  callRoute: (agentId: string, path: string, external: boolean) => Promise<{ status: number; body: unknown }>;
  /** `null` when the path does not exist. */
  stat: (path: string) => { isFile(): boolean } | null;
  /** Electron's `shell.openExternal`: rejects when nothing handles the address. */
  openExternal: (url: string) => Promise<void>;
};

type RouteReply = { kind?: unknown; absolutePath?: unknown; error?: unknown };

/** `vscode://file/…` for an absolute local path: every segment encoded, so a name never adds a query or a fragment. */
export function vscodeFileUrl(path: string, platform: NodeJS.Platform): string {
  const slashed = platform === 'win32' ? `/${path.replace(/\\/g, '/')}` : path;
  const encoded = slashed.split('/').map((part) => (/^[a-z]:$/i.test(part) ? part : encodeURIComponent(part))).join('/');
  return `vscode://file${encoded}`;
}

/**
 * "Open in VS Code" from a file link of the chat. Same trust model as
 * `openEntryWithApp`: the renderer names an agent and a path, this process asks
 * the daemon with the user's session (which applies confinement, or
 * `files:external` outside the folder) and hands VS Code only the absolute path
 * it answers. The page never composes the address the system opens.
 */
export async function openInEditor(
  sender: { isWindow: boolean; isMainFrame: boolean; url: string },
  uiOrigin: string,
  input: unknown,
  deps: OpenInEditorDeps,
): Promise<OpenFileOutcome> {
  let trusted = false;
  try {
    trusted = sender.isWindow && sender.isMainFrame
      && new URL(sender.url).origin === new URL(uiOrigin).origin;
  } catch { /* Reject malformed or missing frame URLs. */ }
  if (!trusted) throw new Error('Opening a file is only available from Timon.');

  const { agentId, path, external } = (input && typeof input === 'object' ? input : {}) as { agentId?: unknown; path?: unknown; external?: unknown };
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
    reply = await deps.callRoute(agentId, path, external === true);
  } catch (err) {
    return { status: 'failed', message: err instanceof Error ? err.message : String(err) };
  }
  const body = (reply.body && typeof reply.body === 'object' ? reply.body : {}) as RouteReply;
  if (reply.status < 200 || reply.status >= 300) {
    return { status: 'failed', message: typeof body.error === 'string' ? body.error : null };
  }
  if (body.kind !== 'client' || typeof body.absolutePath !== 'string') return { status: 'failed', message: null };

  const target = body.absolutePath;
  const flavor = deps.platform === 'win32' ? win32 : posix;
  // `\\host\share` and `\\?\…` make Windows authenticate against a remote machine.
  if (target.length > MAX_PATH_LENGTH || target.includes('\0') || !flavor.isAbsolute(target)
    || (deps.platform === 'win32' && /^[\\/]{2}/.test(target))) {
    return { status: 'failed', message: 'Invalid path.' };
  }
  if (!deps.stat(target)?.isFile()) return { status: 'failed', message: 'File not found.' };
  try {
    await deps.openExternal(vscodeFileUrl(target, deps.platform));
  } catch (err) {
    return { status: 'failed', message: err instanceof Error ? err.message : String(err) };
  }
  return { status: 'opened' };
}
