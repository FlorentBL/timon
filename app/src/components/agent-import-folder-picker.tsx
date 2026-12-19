'use client';

/**
 * The app's answer to the agent import's "Choose a folder"
 * (`PICK_FOLDER_EVENT`): a plugin cannot open the app's folder browser, so
 * the app opens it, the one Settings and projects use, on the machine the
 * window drives, and hands the chosen folder back. Mounted once in the root
 * layout: the import assistant paints in Settings, onboarding, and on the
 * Agents and Bots pages.
 */
import { useEffect, type ReactElement } from 'react';
import { reportDirectoryPick, useDirectoryPicker } from '@/components/directory-browser';

/** The agent import's event (`PICK_FOLDER_EVENT` of its contract): cancelable, `detail.respond(path | null)`. */
export const PICK_FOLDER_EVENT = 'timon:agent-import:pick-folder';

type PickFolderRequest = { respond?: unknown };

export function AgentImportFolderPicker(): ReactElement {
  const { pick, dialog } = useDirectoryPicker();
  useEffect(() => {
    const onPick = (event: Event): void => {
      const respond = (event as CustomEvent<PickFolderRequest | null>).detail?.respond;
      if (typeof respond !== 'function') return;
      event.preventDefault();
      void pick('')
        .then((outcome) => {
          reportDirectoryPick(outcome);
          respond(outcome.status === 'chosen' ? outcome.path : null);
        })
        .catch(() => respond(null));
    };
    window.addEventListener(PICK_FOLDER_EVENT, onPick);
    return () => window.removeEventListener(PICK_FOLDER_EVENT, onPick);
  }, [pick]);
  return dialog;
}
