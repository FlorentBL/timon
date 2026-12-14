'use client';

/**
 * The help of `/agents`: a small "?" button at the top of the column over the
 * "+" one, above the search's magnifier (`agents-search.tsx`), which opens a
 * card of short sentences and a sketch of how workspaces, projects and agents
 * fit together. Every view of the page shows it; the gesture lines follow the
 * active view, since only the canvas drags nodes around, and so does the line
 * of the search keys, which reach the search of the view on screen.
 *
 * A plugin adds its own line through the `agents.help.item` list slot, painted
 * under the product's lines.
 *
 * On a phone the page's bottom bar opens it from the menu of its view button (`control`):
 * no button of its own, and the card stands across the page, above the bar.
 * "The page", not the screen: split, an island holds it, and the card keeps
 * to the island's box (`page-frame.tsx`).
 */

import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactElement, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { NativeViewCover } from '@/lib/native-view-cover';
import { SlotRegion } from '@/lib/plugin-host/render';
import { placePopover } from '@/lib/popover-placement';
import { t } from '@/lib/i18n';
import { placeAbove, usePageFrame } from './page-frame';

export const AGENTS_HELP_ITEM_SLOT = 'agents.help.item';

/** What the card says, in reading order: the structure first, then the gestures of `view`. */
export function agentsHelpLines(view: string): string[] {
  return [
    t('agentsHelp.workspace'),
    t('agentsHelp.workspaceLead'),
    t('agentsHelp.project'),
    t('agentsHelp.projectLead'),
    t('agentsHelp.free'),
    t('agentsHelp.main'),
    ...(view === 'canvas'
      ? [t('agentsHelp.drag'), t('agentsHelp.menuCanvas'), t('agentsHelp.workspaceWheel'), t('agentsHelp.workspaceMenu'), t('agentsHelp.emptyWorkspace')]
      : [t('agentsHelp.menu')]),
    // The search keys, on the views that take them (`view-search-shortcut.ts`).
    ...(view === 'canvas' ? [t('agentsHelp.searchCanvas')] : view === 'projects' ? [t('agentsHelp.searchProjects')] : []),
  ];
}

/** The phone's card: at most `max-w-sm`, 12px off the page's sides and above the bar, 24px under its top. */
export const MOBILE_HELP_CARD = { maxWidth: 384, edge: 12, gap: 12, top: 24 } as const;

const FOCUSABLE = 'a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"]), [contenteditable="true"]';

export function AgentsHelp({ view, control }: {
  view: string;
  /**
   * Opened from elsewhere (the phone's bar): no button, and `close` gives the
   * focus back to the opener. `frame` is a `PageFrameProbe` of the page, the
   * card stands above `anchor` (the bar).
   */
  control?: {
    open: boolean;
    close: (restore: boolean) => void;
    frame: RefObject<HTMLElement | null>;
    anchor: RefObject<HTMLElement | null>;
  };
}): ReactElement {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [own, setOpen] = useState(false);
  const open = control ? control.open : own;
  const controlRef = useRef(control);
  controlRef.current = control;
  const noFrame = useRef<HTMLElement | null>(null);

  const close = (restore: boolean) => {
    if (controlRef.current) { controlRef.current.close(restore); return; }
    setOpen(false);
    if (restore) button.current?.focus();
  };

  useLayoutEffect(() => {
    if (!open) return;
    const card = panel.current;
    if (!card) return;
    // Across the page, above the phone's bar: placed from the page's frame, below.
    if (controlRef.current) {
      card.focus();
      return;
    }
    const place = () => {
      const rect = button.current?.getBoundingClientRect();
      if (!rect) return;
      const pos = placePopover(rect, { width: window.innerWidth, height: window.innerHeight }, { align: 'end', width: 320, maxHeight: 680 });
      card.style.left = `${pos.left}px`;
      card.style.top = pos.top === undefined ? '' : `${pos.top}px`;
      card.style.bottom = pos.bottom === undefined ? '' : `${pos.bottom}px`;
      card.style.width = `${pos.width}px`;
      card.style.maxHeight = `${pos.maxHeight}px`;
    };
    place();
    card.focus();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [open]);

  usePageFrame(control?.frame ?? noFrame, open && Boolean(control), ({ content }) => {
    const card = panel.current;
    if (!card) return;
    const anchor = controlRef.current?.anchor.current?.getBoundingClientRect();
    const pos = placeAbove(content, anchor ? anchor.top : content.top + content.height, window.innerHeight, MOBILE_HELP_CARD);
    card.style.left = `${pos.left}px`;
    card.style.width = `${pos.width}px`;
    card.style.bottom = `${pos.bottom}px`;
    card.style.maxHeight = `${pos.maxHeight}px`;
  });

  useEffect(() => {
    if (!open) return;
    const onOutside = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node) || panel.current?.contains(target) || button.current?.contains(target)) return;
      // Clicking another control hands the focus to it; a click on the blank page brings it back here.
      close(!(target instanceof Element && target.closest(FOCUSABLE)));
    };
    document.addEventListener('pointerdown', onOutside);
    return () => document.removeEventListener('pointerdown', onOutside);
  }, [open]);

  const lines = agentsHelpLines(view);
  return <>
    {!control && <button
      ref={button}
      type="button"
      data-agents-help-trigger
      aria-label={t('agentsHelp.label')}
      title={t('agentsHelp.label')}
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-controls={open ? id : undefined}
      onClick={() => (open ? close(true) : setOpen(true))}
      className="fixed bottom-[120px] right-[22px] z-[7] grid size-9 place-items-center rounded-full bg-card text-[15px] font-semibold text-muted-foreground shadow-elev-2 transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background aria-expanded:bg-accent aria-expanded:text-accent-foreground"
    >
      <span aria-hidden="true">?</span>
    </button>}
    {open && createPortal(
      <div
        ref={panel}
        id={id}
        role="dialog"
        aria-labelledby={`${id}-title`}
        tabIndex={-1}
        data-agents-context-local=""
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || event.defaultPrevented) return;
          event.preventDefault();
          event.stopPropagation();
          close(true);
        }}
        onContextMenu={(event) => event.stopPropagation()}
        data-agents-help-card
        className="fixed z-[60] overflow-y-auto overscroll-contain rounded-xl bg-popover px-4 pb-4 pt-3.5 text-popover-foreground shadow-elev-3 outline-none motion-safe:animate-in motion-safe:fade-in-0 motion-safe:zoom-in-95"
      >
        <NativeViewCover />
        <h2 id={`${id}-title`} className="text-[13px] font-semibold">{t('agentsHelp.title')}</h2>
        <AgentsHelpDiagram className="mt-3 w-full rounded-lg bg-background/60 px-1 py-1.5" />
        <ul className="mt-3 space-y-1.5 text-[12.5px] leading-snug">
          {lines.map((line) => <li key={line} className="flex gap-2">
            <span aria-hidden="true" className="mt-[0.45em] size-1.5 shrink-0 rounded-full bg-primary/70" />
            <span>{line}</span>
          </li>)}
        </ul>
        <SlotRegion name={AGENTS_HELP_ITEM_SLOT} className="mt-1.5 space-y-1.5 text-[12.5px] leading-snug" />
      </div>,
      document.body,
    )}
  </>;
}

/**
 * The sketch, in the canvas's Constellation idiom: a workspace's lead on top,
 * two projects each led by an orchestrator, their agents below, and a free
 * agent outside, dashed. Theme colours only, so it reads in
 * light and dark; the captions are text, translated like the rest.
 */
function AgentsHelpDiagram({ className }: { className?: string }): ReactElement {
  const link = 'hsl(var(--muted-foreground) / 0.45)';
  const lead = { stroke: 'hsl(var(--primary))', strokeWidth: 1.6, fill: 'hsl(var(--card))' };
  const agent = { stroke: 'hsl(var(--muted-foreground) / 0.8)', strokeWidth: 1.2, fill: 'hsl(var(--card))' };
  const caption = { fill: 'hsl(var(--muted-foreground))', fontSize: 9.5 };
  const projects = [{ x: 66, agents: [38, 80] }, { x: 170, agents: [150, 192] }];
  return <svg viewBox="0 0 288 136" role="img" aria-label={t('agentsHelp.diagram')} className={className}>
    {projects.map((p) => <g key={p.x}>
      <line x1={118} y1={30} x2={p.x} y2={70} stroke={link} />
      {p.agents.map((x) => <line key={x} x1={p.x} y1={70} x2={x} y2={106} stroke={link} />)}
    </g>)}
    <circle cx={118} cy={30} r={9} {...lead} />
    <text x={118} y={14} textAnchor="middle" {...caption}>{t('agentsHelp.diagramWorkspace')}</text>
    {projects.map((p, i) => <g key={p.x}>
      <circle cx={p.x} cy={70} r={8} {...lead} />
      <text x={i === 0 ? p.x - 13 : p.x + 13} y={67} textAnchor={i === 0 ? 'end' : 'start'} {...caption}>{t('agentsHelp.diagramProject')}</text>
      {p.agents.map((x) => <circle key={x} cx={x} cy={106} r={6} {...agent} />)}
    </g>)}
    <text x={59} y={128} textAnchor="middle" {...caption}>{t('agentsHelp.diagramAgents')}</text>
    <circle cx={252} cy={96} r={7} fill="none" stroke="hsl(var(--muted-foreground))" strokeWidth={1.2} strokeDasharray="2.5 2.5" />
    <text x={252} y={120} textAnchor="middle" {...caption}>{t('agentsHelp.diagramFree')}</text>
  </svg>;
}
