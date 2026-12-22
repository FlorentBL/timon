/**
 * Gestures on a file that the Files widget and the file links of the chat
 * share, with the answer each gives the user.
 */
import { toast } from 'sonner';
import { copyToClipboard } from '@/lib/clipboard';
import { desktopBridge } from '@/lib/desktop';
import { rawFileUrl } from '@/lib/file-preview/kind';
import { t } from '@/lib/i18n';
import { revealOnDesktop } from '@/lib/reveal-entry';

/** Shows a path of the agent's folder (`external`: an absolute one) in the file manager, and says what happened. */
export async function revealAgentEntry(agentId: string, path: string, external = false): Promise<void> {
  const outcome = await revealOnDesktop({ agentId, path, external, bridge: desktopBridge() });
  if (outcome.status === 'opened') toast.success(t('chatPage.openedInExplorer', { path: path || '/' }));
  else if (outcome.status === 'no-desktop') toast.error(t('chatPage.revealNoDesktop'));
  else toast.error(outcome.message || t('chatPage.openFailed'));
}

/** Whether this window can hand a file to VS Code: a desktop app recent enough. */
export function canOpenInVsCode(): boolean {
  return typeof desktopBridge()?.openInEditor === 'function';
}

export async function openInVsCode(agentId: string, path: string, external = false): Promise<void> {
  const open = desktopBridge()?.openInEditor;
  if (!open) return;
  let status: unknown;
  let message: unknown;
  try {
    const outcome = await open({ agentId, path, ...(external ? { external } : {}) });
    ({ status, message } = (outcome ?? {}) as { status?: unknown; message?: unknown });
  } catch (err) {
    message = err instanceof Error ? err.message : String(err);
  }
  if (status === 'opened') return;
  if (status === 'remote') toast.error(t('filePreview.openRemote'));
  else toast.error(t('fileLink.editorFailed'), typeof message === 'string' ? { description: message } : undefined);
}

/**
 * Downloads a file of the agent's folder, or (`external`) one outside it. Asked
 * for one byte first: a refused download would otherwise be saved as a file
 * holding the daemon's error.
 */
export async function downloadAgentFile(agentId: string, path: string, external = false): Promise<void> {
  const url = rawFileUrl(agentId, path, true, external);
  let status = 0;
  try {
    const probe = await fetch(url, { headers: { range: 'bytes=0-0' } });
    status = probe.status;
    await probe.body?.cancel();
  } catch { /* Told below like any other failure. */ }
  // 416: an empty file has no first byte, and downloads all the same.
  if (!(status >= 200 && status < 300) && status !== 416) {
    toast.error(status === 403 ? t('fileLink.forbidden') : t('fileLink.downloadFailed', { path }));
    return;
  }
  const link = document.createElement('a');
  link.href = url;
  link.download = path.split(/[\\/]/).pop() || path;
  link.click();
}

export async function copyFilePath(text: string | null): Promise<void> {
  const ok = text !== null && await copyToClipboard(text);
  if (ok) toast.success(t('chatPage.fileMenu.pathCopied'));
  else toast.error(t('chatPage.fileMenu.pathCopyFailed'));
}
