'use client';

/**
 * The whole Marketplace as a drop zone: a file of the computer dragged over the
 * frame this component is mounted in raises a veil, and dropping it opens the
 * install sheet. Nothing installs on the drop.
 *
 * The listeners are the window's, after every zone of the page had its say: a
 * drag already taken is left alone, and any other file drag is cancelled so the
 * browser never opens the file it was given.
 */
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { PackagePlus } from 'lucide-react';
import { toast } from 'sonner';
import { usePluginInstall } from '@/components/use-plugin-install';
import { t } from '@/lib/i18n';
import { carriesFiles, pluginDropRefusal, readPluginDrop } from '@/lib/plugin-drop';
import { useOptionalPluginsArea, type PluginsArea } from './area-data';

/** A window over the page keeps the drop to itself: the veil stays down. */
const OPEN_DIALOG = '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"], [aria-modal="true"], dialog[open]';

export function AreaFileDrop(): ReactElement | null {
  const area = useOptionalPluginsArea();
  return area ? <FileDrop area={area} /> : null;
}

function FileDrop({ area }: { area: PluginsArea }): ReactElement {
  const anchor = useRef<HTMLSpanElement>(null);
  const [over, setOver] = useState(false);
  const { staging, stageFile, returnFocus, dialogs } = usePluginInstall({ onInstalled: area.reload });
  // Read by the listeners, which are attached once.
  const latest = useRef({ canInstall: area.canInstall, busy: staging !== null, stageFile, returnFocus });
  latest.current = { canInstall: area.canInstall, busy: staging !== null, stageFile, returnFocus };

  useEffect(() => {
    const frame = anchor.current?.parentElement;
    if (!frame) return;
    // A drag begun in the page carries `Files` too when it holds an image.
    let internal = false;
    // Escape lowered the veil: it stays down until the drag leaves.
    let dismissed = false;
    let shown = false;
    const show = (next: boolean): void => { shown = next; setOver(next); };
    const inside = (node: EventTarget | null): boolean => node instanceof Node && frame.contains(node);
    const accepts = (event: DragEvent): boolean => (
      latest.current.canInstall && !latest.current.busy && !dismissed && inside(event.target) && !document.querySelector(OPEN_DIALOG)
    );

    const onDragStart = (): void => { internal = true; };
    // No pointer event is sent during a drag: one of these means it is over.
    const onRest = (): void => { internal = false; dismissed = false; if (shown) show(false); };
    const onOver = (event: DragEvent): void => {
      if (internal || !carriesFiles(event.dataTransfer)) return;
      if (event.defaultPrevented) { if (shown) show(false); return; }
      event.preventDefault();
      const takes = accepts(event);
      event.dataTransfer.dropEffect = takes ? 'copy' : 'none';
      show(takes);
    };
    // Leaving for nothing is leaving the window, or cancelling the drag.
    const onLeave = (event: DragEvent): void => {
      if (inside(event.relatedTarget)) return;
      dismissed = false;
      show(false);
    };
    const onDrop = (event: DragEvent): void => {
      const own = internal;
      internal = false;
      if (own || !carriesFiles(event.dataTransfer) || event.defaultPrevented) { show(false); return; }
      event.preventDefault();
      const takes = accepts(event);
      dismissed = false;
      show(false);
      if (!takes) return;
      const drop = readPluginDrop(event.dataTransfer);
      if (!drop) return;
      if (!drop.ok) {
        toast.error(pluginDropRefusal(drop.reason));
        return;
      }
      latest.current.returnFocus.remember();
      void latest.current.stageFile(drop.file);
    };
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || !shown) return;
      dismissed = true;
      show(false);
    };

    window.addEventListener('dragstart', onDragStart, true);
    window.addEventListener('dragend', onRest, true);
    window.addEventListener('pointerdown', onRest, true);
    window.addEventListener('pointermove', onRest, true);
    window.addEventListener('dragenter', onOver);
    window.addEventListener('dragover', onOver);
    window.addEventListener('dragleave', onLeave);
    window.addEventListener('drop', onDrop);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('dragstart', onDragStart, true);
      window.removeEventListener('dragend', onRest, true);
      window.removeEventListener('pointerdown', onRest, true);
      window.removeEventListener('pointermove', onRest, true);
      window.removeEventListener('dragenter', onOver);
      window.removeEventListener('dragover', onOver);
      window.removeEventListener('dragleave', onLeave);
      window.removeEventListener('drop', onDrop);
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  const reading = staging !== null;

  return (
    <>
      <span ref={anchor} hidden />
      {(over || reading) && (
        // It takes the pointer: once up, the drag is over it and nothing under
        // it (a plugin's frame included) can flicker it or take the file.
        <div className="absolute inset-0 z-50 flex rounded-[var(--timon-island-radius)] bg-background/85 p-3 backdrop-blur-sm" data-plugin-drop-veil="">
          <div className="pointer-events-none flex flex-1 flex-col items-center justify-center gap-4 rounded-xl border-2 border-dashed border-primary bg-primary/10 px-6 text-center">
            <span className="flex h-16 w-16 items-center justify-center rounded-full bg-primary/20 text-primary">
              <PackagePlus className="h-8 w-8" aria-hidden />
            </span>
            <p className="m-0 text-lg font-semibold" role="status">
              {reading ? t('pluginsPage.install.reading') : t('pluginsPage.install.drop.veil')}
            </p>
            {!reading && <p className="m-0 text-[13px] text-muted-foreground">{t('pluginsPage.install.drop.reminder')}</p>}
          </div>
        </div>
      )}
      {dialogs}
    </>
  );
}
