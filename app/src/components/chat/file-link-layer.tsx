'use client';

/**
 * What the file links of a chat thread do: open on click, say their full path
 * on hover, and offer a menu on right click. The thread's links are born from a
 * `dangerouslySetInnerHTML`: React manages none of them, so native listeners
 * on the thread's container handle them all.
 *
 * A file outside the agent's folder is only reached through the same
 * confirmation, whichever gesture asked; the daemon then applies
 * `files:external` to what follows.
 */
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { Code, Copy, Download, FileDiff, FolderSymlink } from 'lucide-react';
import { toast } from 'sonner';

import { ExternalFileDialog } from '@/components/chat/external-file-dialog';
import { FileContextMenu, type FileMenuItem } from '@/components/chat/file-context-menu';
import { FileDiffDialog } from '@/components/chat/file-diff-dialog';
import { canOpenInVsCode, copyFilePath, downloadAgentFile, openInVsCode, revealAgentEntry } from '@/lib/file-actions';
import { editsOfFile, fullPathOf, type EditCall, type FileEdit } from '@/lib/file-link-targets';
import { resolveFileLink, type FileLink } from '@/lib/file-links';
import { readAgentFile } from '@/lib/file-viewer';
import { t } from '@/lib/i18n';
import { openAgentFile } from '@/lib/open-agent-file';

type Menu = { link: FileLink; fullPath: string; edits: FileEdit[]; x: number; y: number };

export function FileLinkLayer({ container, agentId, cwd, toolCalls }: {
  container: RefObject<HTMLElement | null>;
  agentId: string;
  /** The agent's folder; without one no link names a file of it. */
  cwd: string | undefined;
  /** The thread's tool calls, read when a menu opens. */
  toolCalls: () => readonly EditCall[];
}) {
  // An action on a file outside the agent's folder waits for the user's yes.
  const [pending, setPending] = useState<{ path: string; run: () => void } | null>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [diff, setDiff] = useState<{ path: string; edits: FileEdit[] } | null>(null);
  const latest = useRef({ cwd, toolCalls });
  latest.current = { cwd, toolCalls };

  const guarded = useCallback((link: FileLink, run: () => void) => {
    if (link.kind === 'outside') setPending({ path: link.path, run });
    else run();
  }, []);

  useEffect(() => {
    const root = container.current;
    if (!root) return;
    setMenu(null);
    setPending(null);
    setDiff(null);
    const fileLinkAt = (ev: Event) => {
      const anchor = (ev.target as HTMLElement | null)?.closest?.('a[href]') as HTMLElement | null;
      const folder = latest.current.cwd;
      if (!anchor || !folder) return null;
      const link = resolveFileLink(anchor.getAttribute('href') ?? '', [folder]);
      return link ? { anchor, link, folder } : null;
    };
    // A link to a file the agent made points at the machine it runs on and
    // never works from a browser: open it in the Files viewer instead.
    const onClick = (ev: MouseEvent) => {
      if (ev.button !== 0 || ev.defaultPrevented) return;
      const at = fileLinkAt(ev);
      if (!at) return;
      ev.preventDefault();
      guarded(at.link, () => void openAgentFile(agentId, at.link.path, at.link.kind === 'outside'));
    };
    const onHover = (ev: MouseEvent) => {
      const at = fileLinkAt(ev);
      if (at) at.anchor.title = fullPathOf(at.folder, at.link);
    };
    // Preventing the default also keeps the desktop app's own link menu shut.
    const onContextMenu = (ev: MouseEvent) => {
      const at = fileLinkAt(ev);
      if (!at) return;
      ev.preventDefault();
      ev.stopPropagation();
      const fullPath = fullPathOf(at.folder, at.link);
      // The keyboard's menu key reports no pointer: the menu opens under the link.
      const box = ev.clientX || ev.clientY ? null : at.anchor.getBoundingClientRect();
      setMenu({
        link: at.link,
        fullPath,
        edits: editsOfFile(latest.current.toolCalls(), at.folder, fullPath),
        x: box ? box.left : ev.clientX,
        y: box ? box.bottom : ev.clientY,
      });
    };
    root.addEventListener('click', onClick);
    root.addEventListener('mouseover', onHover);
    root.addEventListener('contextmenu', onContextMenu);
    return () => {
      root.removeEventListener('click', onClick);
      root.removeEventListener('mouseover', onHover);
      root.removeEventListener('contextmenu', onContextMenu);
    };
  }, [container, agentId, guarded]);

  const closeMenu = useCallback(() => setMenu(null), []);

  /** The transcript holds the edits, but showing them still asks what opening the file does. */
  async function openDiff({ link, fullPath, edits }: Menu): Promise<void> {
    if (link.kind === 'outside') {
      const read = await readAgentFile(agentId, link.path, true);
      if (!('file' in read) && read.status === 403) {
        toast.error(t('fileLink.forbidden'));
        return;
      }
    }
    setDiff({ path: fullPath, edits });
  }

  function itemsOf(at: Menu): FileMenuItem[] {
    const { link, fullPath } = at;
    const external = link.kind === 'outside';
    const icon = (Icon: typeof Code) => <Icon className="size-4" aria-hidden />;
    const items: FileMenuItem[] = [];
    if (at.edits.length > 0) {
      items.push({ key: 'diff', label: t('fileLink.openDiff'), icon: icon(FileDiff), onSelect: () => guarded(link, () => void openDiff(at)) });
    }
    if (canOpenInVsCode()) {
      items.push({ key: 'vscode', label: t('fileLink.openInVsCode'), icon: icon(Code), onSelect: () => guarded(link, () => void openInVsCode(agentId, link.path, external)) });
    }
    items.push(
      { key: 'reveal', label: t('chatPage.fileMenu.reveal'), icon: icon(FolderSymlink), onSelect: () => guarded(link, () => void revealAgentEntry(agentId, link.path, external)) },
      { key: 'download', label: t('filePreview.download'), icon: icon(Download), onSelect: () => guarded(link, () => void downloadAgentFile(agentId, link.path, external)) },
    );
    // A file outside the folder has no path relative to it.
    if (!external) {
      items.push({ key: 'copy-rel-path', label: t('chatPage.fileMenu.copyRelativePath'), icon: icon(Copy), onSelect: () => void copyFilePath(link.path) });
    }
    items.push({ key: 'copy-path', label: t('chatPage.fileMenu.copyPath'), icon: icon(Copy), onSelect: () => void copyFilePath(fullPath) });
    return items;
  }

  return (
    <>
      {menu && <FileContextMenu x={menu.x} y={menu.y} label={menu.fullPath} items={itemsOf(menu)} onClose={closeMenu} />}
      <FileDiffDialog diff={diff} onClose={() => setDiff(null)} />
      <ExternalFileDialog
        path={pending?.path ?? null}
        onClose={() => setPending(null)}
        onConfirm={() => { setPending(null); pending?.run(); }}
      />
    </>
  );
}
