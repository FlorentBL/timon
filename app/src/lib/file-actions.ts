/**
 * Gestures on a file that the Files widget and the file links of the chat
 * share, with the answer each gives the user.
 */
import { toast } from 'sonner';
import { copyToClipboard } from '@/lib/clipboard';
import { desktopBridge } from '@/lib/desktop';
import { t } from '@/lib/i18n';
import { revealOnDesktop } from '@/lib/reveal-entry';

/** Shows a path of the agent's folder in the file manager, and says what happened. */
export async function revealAgentEntry(agentId: string, path: string): Promise<void> {
  const outcome = await revealOnDesktop({ agentId, path, bridge: desktopBridge() });
  if (outcome.status === 'opened') toast.success(t('chatPage.openedInExplorer', { path: path || '/' }));
  else if (outcome.status === 'no-desktop') toast.error(t('chatPage.revealNoDesktop'));
  else toast.error(outcome.message || t('chatPage.openFailed'));
}

export async function copyFilePath(text: string | null): Promise<void> {
  const ok = text !== null && await copyToClipboard(text);
  if (ok) toast.success(t('chatPage.fileMenu.pathCopied'));
  else toast.error(t('chatPage.fileMenu.pathCopyFailed'));
}
