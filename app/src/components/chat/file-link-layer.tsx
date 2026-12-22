'use client';

/**
 * What the file links of a chat thread do. The thread's links are born from a
 * `dangerouslySetInnerHTML`: React manages none of them, so native listeners
 * on the thread's container handle them all.
 */
import { useEffect, useRef, useState, type RefObject } from 'react';
import { ExternalFileDialog } from '@/components/chat/external-file-dialog';
import { resolveFileLink } from '@/lib/file-links';
import { openAgentFile } from '@/lib/open-agent-file';

export function FileLinkLayer({ container, agentId, cwd }: {
  container: RefObject<HTMLElement | null>;
  agentId: string;
  /** The agent's folder; without one no link names a file of it. */
  cwd: string | undefined;
}) {
  // A link to a file outside the agent's folder waits for the user's yes.
  const [externalLink, setExternalLink] = useState<string | null>(null);
  const cwdRef = useRef(cwd);
  cwdRef.current = cwd;

  useEffect(() => {
    const root = container.current;
    if (!root) return;
    // A link to a file the agent made points at the machine it runs on and
    // never works from a browser: open it in the Files viewer instead.
    const onClick = (ev: MouseEvent) => {
      const link = (ev.target as HTMLElement | null)?.closest?.('a[href]');
      const folder = cwdRef.current;
      if (!link || !folder || ev.button !== 0 || ev.defaultPrevented) return;
      const resolved = resolveFileLink(link.getAttribute('href') ?? '', [folder]);
      if (!resolved) return;
      ev.preventDefault();
      if (resolved.kind === 'outside') setExternalLink(resolved.path);
      else void openAgentFile(agentId, resolved.path);
    };
    root.addEventListener('click', onClick);
    return () => root.removeEventListener('click', onClick);
  }, [container, agentId]);

  return (
    <ExternalFileDialog
      path={externalLink}
      onClose={() => setExternalLink(null)}
      onConfirm={(path) => { setExternalLink(null); void openAgentFile(agentId, path, true); }}
    />
  );
}
