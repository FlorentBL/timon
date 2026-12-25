'use client';

/**
 * The whole Marketplace as a drop zone: a file of the computer dragged over the
 * frame this component is mounted in raises a veil, and dropping it on the veil
 * opens the install sheet. Nothing installs on the drop.
 *
 * The veil stays mounted, hidden at rest: the browser drops on the element of
 * the last `dragover`, and one removed meanwhile gets the drop out of the
 * document, where nobody hears it. It has its own `dragover` and `drop`.
 *
 * The window's listeners, after every zone of the page had its say, only raise
 * and lower it: a drag already taken is left alone, and any other file drag is
 * cancelled so the browser never opens the file it was given.
 */
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { PackagePlus } from 'lucide-react';
import { toast } from 'sonner';
import { usePluginInstall } from '@/components/use-plugin-install';
import { t } from '@/lib/i18n';
import { carriesFiles, pluginDropRefusal, readPluginDrop } from '@/lib/plugin-drop';
import { cn } from '@/lib/utils';
import { useOptionalPluginsArea, type PluginsArea } from './area-data';

/** A window over the page keeps the drop to itself: the veil stays down. */
const OPEN_DIALOG = '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"], [aria-modal="true"], dialog[open]';

/** A leave that no `dragover` follows within this delay is a real one. */
const LEAVE_MS = 200;

export function AreaFileDrop(): ReactElement | null {
  const area = useOptionalPluginsArea();
  return area ? <FileDrop area={area} /> : null;
}

function FileDrop({ area }: { area: PluginsArea }): ReactElement {
  const veil = useRef<HTMLDivElement>(null);
  const [over, setOver] = useState(false);
  const { staging, stageFile, returnFocus, dialogs } = usePluginInstall({ onInstalled: area.reload });
  // Read by the listeners, which are attached once.
  const latest = useRef({ canInstall: area.canInstall, busy: staging !== null, stageFile, returnFocus });
  latest.current = { canInstall: area.canInstall, busy: staging !== null, stageFile, returnFocus };

  useEffect(() => {
    const zone = veil.current;
    const frame = zone?.parentElement;
    if (!zone || !frame) return;
    // A drag begun in the page carries `Files` too when it holds an image.
    let internal = false;
    // Escape lowered the veil: it stays down until the drag leaves.
    let dismissed = false;
    let shown = false;
    let leaving: number | undefined;
    const stay = (): void => { window.clearTimeout(leaving); leaving = undefined; };
    const show = (next: boolean): void => { stay(); shown = next; setOver(next); };
    // Not at once: a `dragleave` also comes in the middle of a drag.
    const leaveSoon = (): void => {
      leaving ??= window.setTimeout(() => { dismissed = false; show(false); }, LEAVE_MS);
    };
    const inside = (node: EventTarget | null): boolean => node instanceof Node && frame.contains(node);
    const onVeil = (node: EventTarget | null): boolean => node instanceof Node && zone.contains(node);
    const accepts = (event: DragEvent): boolean => (
      latest.current.canInstall && !latest.current.busy && !dismissed && inside(event.target) && !document.querySelector(OPEN_DIALOG)
    );

    // A file let go on the raised veil ends here: its sheet, or why not.
    const take = (data: DataTransfer | null): void => {
      if (latest.current.busy) {
        toast.info(t('pluginsPage.install.reading'));
        return;
      }
      const drop = data ? readPluginDrop(data) : null;
      if (!drop) {
        toast.error(t('pluginsPage.install.drop.unreadable'));
        return;
      }
      if (!drop.ok) {
        toast.error(pluginDropRefusal(drop.reason));
        return;
      }
      latest.current.returnFocus.remember();
      void latest.current.stageFile(drop.file);
    };

    // Accepting was decided when the veil went up: nothing is asked again.
    const onVeilOver = (event: DragEvent): void => {
      if (internal || !carriesFiles(event.dataTransfer)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = dismissed || latest.current.busy ? 'none' : 'copy';
    };
    const onVeilDrop = (event: DragEvent): void => {
      if (internal) return;
      event.preventDefault();
      const refused = dismissed;
      dismissed = false;
      show(false);
      if (!refused) take(event.dataTransfer);
    };

    const onDragStart = (): void => { internal = true; };
    const onRest = (): void => { internal = false; dismissed = false; show(false); };
    // A pointer event should mean the drag is over; a `dragover` says it is not.
    const onPointerMove = (): void => {
      internal = false;
      if (shown || dismissed) leaveSoon();
    };
    const onOver = (event: DragEvent): void => {
      if (internal || !carriesFiles(event.dataTransfer)) return;
      stay();
      if (onVeil(event.target)) return;
      if (event.defaultPrevented) { if (shown) show(false); return; }
      event.preventDefault();
      const takes = accepts(event);
      event.dataTransfer.dropEffect = takes ? 'copy' : 'none';
      show(takes);
    };
    // Leaving for nothing is leaving the window, or cancelling the drag.
    const onLeave = (event: DragEvent): void => {
      if (!inside(event.relatedTarget)) leaveSoon();
    };
    const onDrop = (event: DragEvent): void => {
      if (onVeil(event.target)) return;
      const own = internal;
      internal = false;
      if (own || !carriesFiles(event.dataTransfer) || event.defaultPrevented) { show(false); return; }
      event.preventDefault();
      // Let go before the drag reached the veil just raised: it was meant for it.
      const takes = shown ? inside(event.target) : accepts(event);
      dismissed = false;
      show(false);
      if (takes) take(event.dataTransfer);
    };
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || !shown) return;
      dismissed = true;
      show(false);
    };

    zone.addEventListener('dragenter', onVeilOver);
    zone.addEventListener('dragover', onVeilOver);
    zone.addEventListener('drop', onVeilDrop);
    window.addEventListener('dragstart', onDragStart, true);
    window.addEventListener('dragend', onRest, true);
    window.addEventListener('pointerdown', onRest, true);
    window.addEventListener('pointermove', onPointerMove, true);
    window.addEventListener('dragenter', onOver);
    window.addEventListener('dragover', onOver);
    window.addEventListener('dragleave', onLeave);
    window.addEventListener('drop', onDrop);
    window.addEventListener('keydown', onKey);
    return () => {
      stay();
      zone.removeEventListener('dragenter', onVeilOver);
      zone.removeEventListener('dragover', onVeilOver);
      zone.removeEventListener('drop', onVeilDrop);
      window.removeEventListener('dragstart', onDragStart, true);
      window.removeEventListener('dragend', onRest, true);
      window.removeEventListener('pointerdown', onRest, true);
      window.removeEventListener('pointermove', onPointerMove, true);
      window.removeEventListener('dragenter', onOver);
      window.removeEventListener('dragover', onOver);
      window.removeEventListener('dragleave', onLeave);
      window.removeEventListener('drop', onDrop);
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  const reading = staging !== null;
  const up = over || reading;

  return (
    <>
      {/* Raised, it takes the pointer: the drag is over it and nothing under
          it (a plugin's frame included) can flicker it or take the file. */}
      <div
        ref={veil}
        className={cn(
          'absolute inset-0 z-50 flex rounded-[var(--timon-island-radius)] bg-background/85 p-3 backdrop-blur-sm',
          !up && 'pointer-events-none invisible',
        )}
        data-plugin-drop-veil=""
      >
        {up && (
          <div className="pointer-events-none flex flex-1 flex-col items-center justify-center gap-4 rounded-xl border-2 border-dashed border-primary bg-primary/10 px-6 text-center">
            <span className="flex h-16 w-16 items-center justify-center rounded-full bg-primary/20 text-primary">
              <PackagePlus className="h-8 w-8" aria-hidden />
            </span>
            <p className="m-0 text-lg font-semibold" role="status">
              {reading ? t('pluginsPage.install.reading') : t('pluginsPage.install.drop.veil')}
            </p>
            {!reading && <p className="m-0 text-[13px] text-muted-foreground">{t('pluginsPage.install.drop.reminder')}</p>}
          </div>
        )}
      </div>
      {dialogs}
    </>
  );
}
