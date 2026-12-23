'use client';

/**
 * The enlarged view of an image of the user, whether already sent or still
 * waiting in the composer, so both open and zoom the same way. Zoom 1 is the
 * fitted size; past it the image overflows its box, which scrolls (touch and
 * arrow keys) and can be dragged with the mouse.
 */

import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Maximize, ZoomIn, ZoomOut } from 'lucide-react';

import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { t } from '@/lib/i18n';
import { cn } from '@/lib/utils';

const ZOOM_STEP = 1.5;
const ZOOM_MAX = 8;

type Point = { x: number; y: number };

export function UserImageDialog({ src, name, onClose }: {
  src: string | null;
  /** File name, shown so the user can check what they are about to send. */
  name?: string;
  onClose: () => void;
}) {
  return (
    <Dialog open={src !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
      {/* Keyed: another image starts at its fitted size. */}
      {src !== null && <ZoomableImage key={src} src={src} name={name} />}
    </Dialog>
  );
}

function ZoomableImage({ src, name }: { src: string; name?: string }) {
  const [zoom, setZoom] = useState(1);
  /** The size of the fitted image, measured when it is first zoomed. */
  const [fitted, setFitted] = useState<{ width: number; height: number } | null>(null);
  const viewRef = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  /** The point at the middle of the view, as a fraction of the content. */
  const centre = useRef<Point>({ x: 0.5, y: 0.5 });
  const drag = useRef<Point | null>(null);
  // Read on the first render, before the dialog takes the focus: there is no
  // `DialogTrigger` to give it back to.
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  const zoomed = zoom > 1 && fitted !== null;

  const zoomTo = (next: number) => {
    const value = Math.min(ZOOM_MAX, Math.max(1, next));
    if (value === zoom) return;
    const view = viewRef.current;
    const image = imageRef.current;
    if (zoom === 1) {
      // Not loaded yet: it has no size to zoom from, and would vanish at 0x0.
      if (!image?.offsetWidth) return;
      setFitted({ width: image.offsetWidth, height: image.offsetHeight });
      centre.current = { x: 0.5, y: 0.5 };
    } else if (view && view.scrollWidth && view.scrollHeight) {
      centre.current = {
        x: (view.scrollLeft + view.clientWidth / 2) / view.scrollWidth,
        y: (view.scrollTop + view.clientHeight / 2) / view.scrollHeight,
      };
    }
    setZoom(value);
  };

  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.scrollLeft = centre.current.x * view.scrollWidth - view.clientWidth / 2;
    view.scrollTop = centre.current.y * view.scrollHeight - view.clientHeight / 2;
  }, [zoom]);

  // The fitted size depends on the window: a resize or a rotated phone starts over.
  useEffect(() => {
    const reset = () => setZoom(1);
    window.addEventListener('resize', reset);
    return () => window.removeEventListener('resize', reset);
  }, []);

  const onKeyDown = (event: React.KeyboardEvent) => {
    // Ctrl/Cmd with these keys stays the browser's own page zoom.
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === '+' || event.key === '=') zoomTo(zoom * ZOOM_STEP);
    else if (event.key === '-') zoomTo(zoom / ZOOM_STEP);
    else if (event.key === '0') zoomTo(1);
    else return;
    event.preventDefault();
  };

  const endDrag = () => { drag.current = null; };
  const label = name || t('chatMedia.image');

  return (
    <DialogContent
      className="chat-media-lightbox max-w-[min(96vw,1400px)] grid-cols-[minmax(0,1fr)] gap-2 p-3 focus-visible:outline-none"
      onKeyDown={onKeyDown}
      // The title says it all: no description to point at.
      aria-describedby={undefined}
      // The first button is inactive at the fitted size: focus the dialog,
      // where the zoom keys work and Tab reaches the buttons.
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        (event.currentTarget as HTMLElement).focus();
      }}
      onCloseAutoFocus={(event) => {
        event.preventDefault();
        if (opener?.isConnected) opener.focus();
      }}
    >
      {/* Room on the right for the dialog's own close button. */}
      <div className="flex min-w-0 items-center gap-1 pr-8">
        <DialogTitle
          className={cn('min-w-0 flex-1 truncate text-sm font-medium leading-normal', !name && 'sr-only')}
          title={name}
        >
          {label}
        </DialogTitle>
        <div className="ml-auto flex shrink-0 gap-1">
          <ZoomButton label={t('chatMedia.zoomOut')} disabled={zoom <= 1} onClick={() => zoomTo(zoom / ZOOM_STEP)}>
            <ZoomOut className="size-4" />
          </ZoomButton>
          <ZoomButton label={t('chatMedia.zoomFit')} disabled={zoom <= 1} onClick={() => zoomTo(1)}>
            <Maximize className="size-4" />
          </ZoomButton>
          <ZoomButton label={t('chatMedia.zoomIn')} disabled={zoom >= ZOOM_MAX} onClick={() => zoomTo(zoom * ZOOM_STEP)}>
            <ZoomIn className="size-4" />
          </ZoomButton>
        </div>
      </div>
      <div
        ref={viewRef}
        tabIndex={zoomed ? 0 : -1}
        className={cn(
          'flex max-h-[80vh] min-w-0 overflow-auto rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          zoomed && 'cursor-grab active:cursor-grabbing',
        )}
        onPointerDown={(event) => {
          // A finger already pans by scrolling.
          if (!zoomed || event.button !== 0 || event.pointerType === 'touch') return;
          drag.current = { x: event.clientX, y: event.clientY };
          event.currentTarget.setPointerCapture?.(event.pointerId);
        }}
        onPointerMove={(event) => {
          if (!drag.current) return;
          event.currentTarget.scrollLeft -= event.clientX - drag.current.x;
          event.currentTarget.scrollTop -= event.clientY - drag.current.y;
          drag.current = { x: event.clientX, y: event.clientY };
        }}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
      >
        {/* Not draggable: a native image drag would drop it back into the composer. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          ref={imageRef}
          src={src}
          alt={label}
          draggable={false}
          className="m-auto block shrink-0 object-contain"
          style={zoomed
            ? { width: fitted.width * zoom, height: fitted.height * zoom, maxWidth: 'none' }
            : { maxWidth: '100%', maxHeight: '80vh' }}
        />
      </div>
    </DialogContent>
  );
}

function ZoomButton({ label, disabled, onClick, children }: {
  label: string;
  disabled: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  // `aria-disabled` rather than `disabled`: a button that disables itself
  // would drop the focus, and the zoom keys with it.
  return (
    <button
      type="button"
      onClick={onClick}
      aria-disabled={disabled}
      aria-label={label}
      title={label}
      className="grid size-8 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-disabled:pointer-events-none aria-disabled:opacity-40"
    >
      {children}
    </button>
  );
}
