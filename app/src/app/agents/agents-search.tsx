'use client';

/**
 * The Agents page's search: a magnifier button, near the "+" one, which finds
 * an agent and shows it on the canvas.
 *
 * - On a phone the button floats over the "+" of the page's bottom bar, on
 *   its axis (the bar holds the box it is painted in), and the search rises
 *   in the page's drawer (`BottomSheet`), 60% of the page at most.
 * - On a wider screen the button floats in the column over the "+", under the
 *   "?", and the search opens in a popup beside it, 420 px tall at most and
 *   kept to the page's box (`page-frame.tsx`).
 *
 * The field stands at the foot of the panel, near the thumb and the button;
 * the list rises above it, the best match closest to the field. It follows
 * every key: the arrows move as the list reads (up runs to the next match),
 * Enter chooses, Escape closes and hands the focus back to the button. On the
 * canvas, `/`, F3, Ctrl/Cmd+F or Ctrl/Cmd+K opens it (`view-search-shortcut.ts`);
 * another view with a search of its own (Projects) takes those keys instead.
 *
 * It is the page's own control, not a slot: what it finds is shown by the
 * canvas, whose node card (`agents.node.card`) is the replaceable surface.
 */
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactElement, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Search } from 'lucide-react';
import { AgentAvatar, agentIdentity } from '@/components/agent-avatar';
import { WorkspaceLogo } from '@/components/workspace-logo';
import type { ActiveAgent } from '@/lib/agent-state';
import { useAgentsView } from '@/lib/agents-views';
import { MENU_DIMMED } from '@/lib/menu-colours';
import { NativeViewCover } from '@/lib/native-view-cover';
import { placePopover } from '@/lib/popover-placement';
import { t } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { agentSearchEntries, searchAgents, type AgentSearchChip, type AgentSearchEntry, type AgentSearchProject, type AgentSearchSource, type AgentSearchWorkspace } from './agents-search-match';
import { BottomSheet } from './bottom-sheet';
import { PageFrameProbe, usePageFrame } from './page-frame';
import { useViewSearchShortcut, VIEW_SEARCH_KEYSHORTCUTS } from './view-search-shortcut';

/** Reads the lists the search looks through, as the canvas reads them. */
async function loadEntries(): Promise<AgentSearchEntry[]> {
  const read = async <T,>(url: string, fallback: T): Promise<T> => {
    try {
      const response = await fetch(url, { cache: 'no-store' });
      return response.ok ? (await response.json()) as T : fallback;
    } catch {
      return fallback;
    }
  };
  const [agents, projects, workspaces, active] = await Promise.all([
    read<{ agents?: AgentSearchSource[] }>('/api/ui/agents', {}),
    read<{ projects?: AgentSearchProject[] }>('/api/ui/projects', {}),
    read<{ workspaces?: AgentSearchWorkspace[] }>('/api/ui/workspaces', {}),
    read<{ agents?: ActiveAgent[] }>('/api/ui/agents/active', {}),
  ]);
  return agentSearchEntries({
    agents: agents.agents ?? [],
    projects: projects.projects ?? [],
    workspaces: workspaces.workspaces ?? [],
    states: new Map((active.agents ?? []).map((agent) => [agent.name, agent.state])),
  });
}

export function AgentsSearch({ host, onChoose }: {
  /**
   * On a phone, the box over the bottom bar's "+" the button is painted in:
   * `null` until the bar is, absent on a wider screen (the floating button).
   */
  host?: HTMLElement | null;
  /** Shows the agent chosen; the search is already closed. */
  onChoose: (name: string) => void;
}): ReactElement {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const frame = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const sheet = host !== undefined;

  const close = useCallback((restore = true) => {
    setOpen(false);
    if (restore) button.current?.focus({ preventScroll: true });
  }, []);
  const choose = (name: string) => {
    close(false);
    onChoose(name);
  };

  // The keys open it on the canvas only (or outside the views' page): the
  // Projects view's own handler takes them there, and only one may answer.
  const view = useAgentsView();
  useViewSearchShortcut({ anchor: frame, enabled: !view || view.active === 'canvas', onSearch: () => setOpen(true) });

  const label = t('agentsSearch.label');
  const trigger = <button
    ref={button}
    type="button"
    data-agents-search-trigger
    aria-label={label}
    title={`${label} (/)`}
    aria-haspopup="dialog"
    aria-expanded={open}
    aria-controls={open ? id : undefined}
    aria-keyshortcuts={VIEW_SEARCH_KEYSHORTCUTS}
    onClick={() => (open ? close() : setOpen(true))}
    className={sheet
      ? 'grid size-11 shrink-0 place-items-center rounded-full bg-card text-muted-foreground shadow-elev-2 transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background aria-expanded:bg-accent aria-expanded:text-accent-foreground'
      : 'fixed bottom-[74px] right-[22px] z-[7] grid size-9 place-items-center rounded-full bg-card text-muted-foreground shadow-elev-2 transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background aria-expanded:bg-accent aria-expanded:text-accent-foreground'}
  >
    <Search aria-hidden className={sheet ? 'size-5' : 'size-4'} />
  </button>;

  return <>
    <PageFrameProbe ref={frame} />
    {host === undefined ? trigger : host ? createPortal(trigger, host) : null}
    {open && createPortal(sheet
      ? <BottomSheet
        id={id}
        name="agents-search-sheet"
        title={label}
        onClose={close}
        frame={frame}
        dragFrom="head"
        fill
        initialFocus={(panel) => panel.querySelector<HTMLElement>('input')}
      >
        <AgentSearchPanel id={id} onChoose={choose} onClose={close} className="px-2" />
      </BottomSheet>
      : <SearchPopup id={id} anchor={button} frame={frame} onClose={close} label={label}>
        <AgentSearchPanel id={id} onChoose={choose} onClose={close} autoFocus className="p-1.5" />
      </SearchPopup>,
    document.body)}
  </>;
}

/** The popup's ceiling on a wide screen, its list included. */
export const SEARCH_POPUP_MAX_HEIGHT = 420;

/**
 * The popup of a wide screen, beside the button and level with its foot, so
 * the field sits next to it; kept to the page's box.
 */
function SearchPopup({ id, anchor, frame, onClose, label, children }: {
  id: string;
  anchor: RefObject<HTMLButtonElement | null>;
  frame: RefObject<HTMLElement | null>;
  onClose: (restore?: boolean) => void;
  label: string;
  children: ReactNode;
}): ReactElement {
  const panel = useRef<HTMLDivElement>(null);
  usePageFrame(frame, true, ({ content }) => {
    const el = panel.current;
    const rect = anchor.current?.getBoundingClientRect();
    if (!el || !rect) return;
    const pos = placePopover(rect, content, { placement: 'beside', align: 'end', width: 360, maxHeight: SEARCH_POPUP_MAX_HEIGHT });
    // `placePopover` answers in the area's own coordinates; the panel is `fixed` on the viewport.
    el.style.left = `${content.left + pos.left}px`;
    el.style.top = pos.top === undefined ? '' : `${content.top + pos.top}px`;
    el.style.bottom = pos.bottom === undefined ? '' : `${window.innerHeight - (content.top + content.height) + pos.bottom}px`;
    el.style.width = `${pos.width}px`;
    el.style.maxHeight = `${pos.maxHeight}px`;
  });
  useLayoutEffect(() => {
    const onOutside = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node) || panel.current?.contains(target) || anchor.current?.contains(target)) return;
      onClose(false);
    };
    document.addEventListener('pointerdown', onOutside);
    return () => document.removeEventListener('pointerdown', onOutside);
  }, [anchor, onClose]);
  return <div
    ref={panel}
    id={id}
    role="dialog"
    aria-label={label}
    data-agents-search-popup
    data-agents-context-local=""
    onKeyDown={(event) => {
      if (event.defaultPrevented) return;
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose(true); }
      else if (event.key === 'Tab') { event.preventDefault(); onClose(true); }
    }}
    className="fixed z-[60] flex flex-col overflow-hidden rounded-xl bg-popover text-popover-foreground shadow-elev-3 outline-none motion-safe:animate-in motion-safe:fade-in-0 motion-safe:zoom-in-95"
  >
    <NativeViewCover />
    {children}
  </div>;
}

/**
 * The list of what it finds, read from the bottom up, over the field. The DOM
 * keeps the best match first, for a screen reader; `flex-col-reverse` paints
 * it just above the field and starts the scroll there.
 */
function AgentSearchPanel({ id, onChoose, onClose, autoFocus, className }: {
  id: string;
  onChoose: (name: string) => void;
  onClose: (restore?: boolean) => void;
  autoFocus?: boolean;
  className?: string;
}): ReactElement {
  const [entries, setEntries] = useState<AgentSearchEntry[] | null>(null);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const list = useRef<HTMLUListElement>(null);

  useEffect(() => {
    let live = true;
    void loadEntries().then((loaded) => { if (live) setEntries(loaded); });
    return () => { live = false; };
  }, []);

  const found = entries ? searchAgents(entries, query) : [];
  const at = Math.min(active, Math.max(0, found.length - 1));
  const optionId = (index: number) => `${id}-option-${index}`;

  useEffect(() => {
    document.getElementById(optionId(at))?.scrollIntoView?.({ block: 'nearest' });
  });

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!found.length) return;
      // Up runs away from the field, to the next match.
      setActive((at + (event.key === 'ArrowUp' ? 1 : found.length - 1)) % found.length);
    } else if (event.key === 'Home' && event.ctrlKey) {
      event.preventDefault();
      setActive(Math.max(0, found.length - 1));
    } else if (event.key === 'End' && event.ctrlKey) {
      event.preventDefault();
      setActive(0);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const chosen = found[at];
      if (chosen) onChoose(chosen.name);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose(true);
    }
  };

  const placeholder = t('agentsSearch.placeholder');
  return <div className={cn('flex min-h-0 flex-1 flex-col gap-1.5', className)}>
    <ul
      ref={list}
      id={`${id}-list`}
      role="listbox"
      aria-label={t('agentsSearch.results')}
      className="flex min-h-0 flex-1 flex-col-reverse overflow-y-auto overscroll-contain"
    >
      {found.map((entry, index) => <AgentOption
        key={entry.name}
        id={optionId(index)}
        entry={entry}
        highlighted={index === at}
        onPoint={() => setActive(index)}
        onChoose={() => onChoose(entry.name)}
      />)}
    </ul>
    {entries && !found.length && <p role="status" data-agents-search-empty className="px-3 py-4 text-center text-sm text-muted-foreground">
      {t('agentsSearch.empty')}
    </p>}
    <div className="flex h-11 shrink-0 items-center gap-2 rounded-lg bg-field/60 px-3 focus-within:ring-2 focus-within:ring-ring">
      <Search aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <input
        type="search"
        role="combobox"
        aria-expanded={found.length > 0}
        aria-controls={`${id}-list`}
        aria-autocomplete="list"
        aria-activedescendant={found.length ? optionId(at) : undefined}
        aria-label={placeholder}
        placeholder={placeholder}
        autoFocus={autoFocus}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        enterKeyHint="go"
        value={query}
        onChange={(event) => { setQuery(event.target.value); setActive(0); }}
        onKeyDown={onKeyDown}
        data-agents-search-input
        className="h-full min-w-0 flex-1 bg-transparent text-[15px] outline-none placeholder:text-muted-foreground md:text-sm [@media_(pointer:coarse)]:text-[16px]"
      />
    </div>
  </div>;
}

function Chip({ chip }: { chip: AgentSearchChip }): ReactElement {
  return <span className="flex min-w-0 max-w-[10rem] items-center gap-1 rounded-full bg-muted/70 px-1.5 py-0.5 text-[11px] group-data-[highlighted]:bg-background/20">
    {chip.logo
      ? <WorkspaceLogo src={chip.logo} className="size-3.5" />
      : <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: chip.color || 'hsl(var(--primary))' }} />}
    <span className={cn('min-w-0 truncate', MENU_DIMMED)}>{chip.label}</span>
  </span>;
}

function AgentOption({ id, entry, highlighted, onPoint, onChoose }: {
  id: string;
  entry: AgentSearchEntry;
  highlighted: boolean;
  onPoint: () => void;
  onChoose: () => void;
}): ReactElement {
  const identity = agentIdentity(entry.agent, entry.projectMeta);
  const working = entry.state === 'thinking' || entry.state === 'needs_action';
  const stateLabel = entry.state === 'needs_action' ? t('agentsSearch.needsYou') : working ? t('agentsSearch.working') : t('agentsSearch.resting');
  return <li
    id={id}
    role="option"
    aria-selected={highlighted}
    data-highlighted={highlighted ? '' : undefined}
    data-agents-search-option={entry.name}
    // The press keeps the focus in the field: the list is driven from there.
    onPointerDown={(event) => event.preventDefault()}
    onPointerMove={(event) => { if (event.pointerType === 'mouse' && !highlighted) onPoint(); }}
    onClick={onChoose}
    className="group flex min-h-12 cursor-pointer items-center gap-3 rounded-lg px-2.5 py-1.5 data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground"
  >
    <AgentAvatar identity={identity} size="md" roleBadge={false} live={false} />
    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
      <span className="flex min-w-0 items-baseline gap-1.5">
        <span className="truncate text-sm font-medium">{entry.label}</span>
        {entry.label !== entry.name && <span className={cn('truncate text-xs', MENU_DIMMED)}>{entry.name}</span>}
      </span>
      {(entry.project || entry.workspace) && <span className="flex min-w-0 items-center gap-1">
        {entry.project && <Chip chip={entry.project} />}
        {entry.workspace && <Chip chip={entry.workspace} />}
      </span>}
    </span>
    <span className="flex shrink-0 items-center gap-1.5 text-[11px]">
      <span
        aria-hidden
        className={cn('size-2 rounded-full', working && 'motion-safe:animate-pulse')}
        style={{ background: entry.state === 'needs_action' ? 'hsl(var(--primary))' : working ? 'hsl(var(--warning))' : 'hsl(var(--muted-foreground) / 0.5)' }}
      />
      <span className={MENU_DIMMED}>{stateLabel}</span>
    </span>
  </li>;
}
