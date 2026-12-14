'use client';

/**
 * Folder browser of the active daemon (TIM-0136), and `useDirectoryPicker()`,
 * the one way a form asks for a folder — or for a file the daemon reads
 * (`pickFile`, TODO #791: a plugin archive, a CLI binary). On this computer's own daemon, in the
 * desktop, it opens the OS dialog as before; on another machine or in a
 * browser, a dialog fed by the daemon that will read the path
 * (`lib/directory-pick.ts`).
 *
 * That dialog is the host of the `directory.picker` slot: it keeps the frame
 * (name, focus, Escape) and the daemon's calls, and paints the slot's
 * occupant inside — the product's browser below (`fallback`, client half of
 * `@timon/settings`) unless a plugin took it. An occupant never builds a path:
 * it shows the levels the daemon serves and hands back one it showed. A path
 * typed in its field goes to the daemon too, which says whether it exists there,
 * and the breadcrumb only cuts the path the daemon served into its prefixes.
 */
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactElement } from 'react';
import { ArrowUp, ChevronDown, ChevronRight, File as FileIcon, Folder, HardDrive, Loader2, MoreHorizontal } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { DirectoryBrowserProvider, useDirectoryBrowser, type DirectoryBrowserValue } from '@/components/directory-browser-context';
import { desktopBridge } from '@/lib/desktop';
import {
  DIRECTORY_MODE, directoryPickSource, openingListing, pickDirectory, readDirectories,
  type DirectoryListError, type DirectoryListing, type DirectoryPick, type DirectoryPickMode, type DirectoryRead,
} from '@/lib/directory-pick';
import { activeMachineId } from '@/lib/machines/machine-storage';
import { SlotSingle, useSlotEntries } from '@/lib/plugin-host/render';
import { DIRECTORY_PICKER_SLOT } from '@/lib/plugin-host/slots';
import { t } from '@/lib/i18n';
import { cn } from '@/lib/utils';

/** One segment of the breadcrumb: its label and the level it opens. */
export type PathCrumb = { label: string; path: string };

/**
 * The breadcrumb of a level the daemon served. Every crumb is a prefix of that
 * path, cut where a separator ends a name: nothing is joined, so a Windows
 * daemon read from a Linux browser (or the reverse) keeps its own spelling.
 * The first crumb is the root the path starts with, from the daemon's
 * `roots` when one matches (drives compare without case).
 */
export function pathCrumbs(path: string, roots: readonly string[]): PathCrumb[] {
  if (!path) return [];
  const windows = /^[A-Za-z]:[\\/]|^\\\\/.test(path);
  const fold = (value: string): string => (windows ? value.toLowerCase() : value);
  const known = roots
    .filter((root) => root && fold(path).startsWith(fold(root)))
    .sort((a, b) => b.length - a.length)[0];
  const fallback = windows ? /^(?:[A-Za-z]:[\\/]?|\\\\[^\\/]+[\\/][^\\/]+[\\/]?)/.exec(path)?.[0] : path.startsWith('/') ? '/' : undefined;
  const rootLength = (known ?? fallback ?? '').length;
  if (rootLength === 0) return [{ label: path, path }];
  const root = path.slice(0, rootLength);
  const crumbs: PathCrumb[] = [{ label: root.replace(/[\\/]+$/, '') || root, path: root }];
  const name = /[^\\/]+/g;
  name.lastIndex = rootLength;
  for (let match = name.exec(path); match; match = name.exec(path)) {
    crumbs.push({ label: match[0], path: path.slice(0, match.index + match[0].length) });
  }
  return crumbs;
}

/** Past this many crumbs, the middle ones fold into a menu: a deep path stays on one line. */
const CRUMBS_SHOWN = 5;

const ROW = 'flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-[13px] outline-none transition-colors hover:bg-foreground/[0.07] focus-visible:bg-foreground/[0.12]';
const CRUMB = 'h-7 min-w-0 max-w-[11rem] shrink-0 rounded-md px-1.5 text-[13px] text-muted-foreground outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:bg-muted focus-visible:text-foreground';

/** The product's folder browser: the default occupant of `directory.picker`. `null` outside a host. */
export function ProductDirectoryBrowser(): ReactElement | null {
  const host = useDirectoryBrowser();
  const [listing, setListing] = useState<DirectoryListing | null>(null);
  const [error, setError] = useState<DirectoryListError | null>(null);
  const [loading, setLoading] = useState(false);
  const [typed, setTyped] = useState('');
  const [showHidden, setShowHidden] = useState(false);
  // File mode: the file the Choose button hands back.
  const [selected, setSelected] = useState<string | null>(null);
  // A late answer for a level the user already left must not repaint it.
  const generation = useRef(0);
  // The level on screen before this one: going up puts the focus back on the folder just closed.
  const left = useRef<string | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const pane = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);

  const land = useCallback(async (read: () => Promise<DirectoryRead>) => {
    const mine = ++generation.current;
    setLoading(true);
    const out = await read();
    if (mine !== generation.current) return;
    setLoading(false);
    if (out.ok) {
      setListing(out.listing);
      setSelected(out.listing.selected ?? null);
      setError(null);
    } else {
      setError(out.error);
    }
  }, []);

  // The host mounts one occupant per request: opening once is enough.
  const opening = host?.opening;
  useEffect(() => {
    if (opening) void land(opening);
    return () => { generation.current += 1; };
  }, [opening, land]);

  // A new level takes the keyboard on its first row (or the folder just left,
  // or the selected file), unless a path is being typed. The dialog's own
  // autofocus lands on the empty field: that is no typing.
  useEffect(() => {
    if (!listing) return;
    const previous = left.current;
    left.current = listing.path;
    const typing = field.current;
    if (typing && typing === document.activeElement && typing.value !== '') return;
    const rows = Array.from(list.current?.querySelectorAll<HTMLButtonElement>('[data-row]') ?? []);
    const target = rows.find((row) => row.dataset.row === previous)
      ?? rows.find((row) => row.dataset.row === listing.selected)
      ?? rows[0];
    // An empty level holds the focus on its pane: Backspace still goes up from there.
    (target ?? pane.current)?.focus();
  }, [listing]);

  if (!host) return null;
  const fileMode = host.mode === 'file';
  // File mode words its own strings; the shared ones (Cancel, Parent folder…) stay.
  const k = (key: string): string => (fileMode ? `directoryBrowser.file.${key}` : `directoryBrowser.${key}`);
  const errorKey = (code: DirectoryListError): string => (
    fileMode && (code === 'forbidden' || code === 'outdated') ? `directoryBrowser.file.errors.${code}` : `directoryBrowser.errors.${code}`
  );
  const go = (path: string | null) => { void land(() => host.read(path)); };
  const up = () => { if (listing?.parent) go(listing.parent); };
  const entries = listing ? listing.entries.filter((entry) => showHidden || !entry.hidden) : [];
  const files = fileMode && listing ? (listing.files ?? []).filter((entry) => showHidden || !entry.hidden || entry.path === selected) : [];
  const blocking = error === 'forbidden' || error === 'outdated';
  const nothing = entries.length === 0 && files.length === 0;
  const crumbs = listing ? pathCrumbs(listing.path, listing.roots) : [];
  const folded = crumbs.length > CRUMBS_SHOWN + 1 ? crumbs.slice(1, crumbs.length - CRUMBS_SHOWN + 1) : [];
  const trail = folded.length ? crumbs.slice(crumbs.length - CRUMBS_SHOWN + 1) : crumbs.slice(1);
  const rootCrumb = crumbs[0];
  const roots = listing?.roots ?? [];

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    // A menu of the breadcrumb (portalled, its events bubble here) keeps its own keys.
    if (target.closest('[role="menu"]')) return;
    const typing = target === field.current;
    const rows = Array.from(list.current?.querySelectorAll<HTMLButtonElement>('[data-row]') ?? []);
    const at = rows.indexOf(target as HTMLButtonElement);
    const focus = (index: number) => { rows[Math.max(0, Math.min(rows.length - 1, index))]?.focus(); };
    if (event.key === 'ArrowDown' && (at >= 0 || typing || rows.length)) {
      event.preventDefault();
      focus(at < 0 ? 0 : at + 1);
    } else if (event.key === 'ArrowUp' && at >= 0) {
      event.preventDefault();
      focus(at - 1);
    } else if ((event.key === 'Home' || event.key === 'End') && at >= 0) {
      event.preventDefault();
      focus(event.key === 'Home' ? 0 : rows.length - 1);
    } else if (event.key === 'Enter' && at >= 0) {
      // Handled here rather than by the button's own click: one gesture, one read.
      event.preventDefault();
      const row = rows[at];
      if (!row) return;
      if (row.dataset.kind === 'file') host.choose(row.dataset.row ?? '');
      else go(row.dataset.row ?? null);
    } else if (event.key === 'Backspace' && !typing && listing?.parent) {
      event.preventDefault();
      up();
    }
  };

  return (
    <TooltipProvider delayDuration={300}>
      {/* `contents`: the host's column lays the parts out, this only listens to the keys. */}
      <div className="contents" onKeyDown={onKeyDown}>
        {/* The host names the dialog for assistive technology; this is what the eye reads. */}
        <h2 aria-hidden className="m-0 pr-6 text-base font-semibold leading-none tracking-tight">{t(k('title'))}</h2>

        <div className="flex min-w-0 items-center gap-1">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost" size="icon" className="size-7 shrink-0"
                aria-label={t('directoryBrowser.up')}
                disabled={!listing?.parent || loading}
                onClick={up}
              >
                <ArrowUp className="size-4" aria-hidden />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{t('directoryBrowser.up')}</TooltipContent>
          </Tooltip>
          <nav aria-label={t('directoryBrowser.breadcrumb')} className="flex min-w-0 flex-1 items-center overflow-hidden">
            {rootCrumb && (roots.length > 1 ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button type="button" className={cn(CRUMB, 'flex items-center gap-1')} aria-label={t('directoryBrowser.roots')}>
                    <HardDrive className="size-3.5 shrink-0" aria-hidden />
                    <span className="truncate">{rootCrumb.label}</span>
                    <ChevronDown className="size-3 shrink-0" aria-hidden />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  {roots.map((root) => (
                    <DropdownMenuItem key={root} onSelect={() => go(root)}>
                      <HardDrive aria-hidden />
                      {root}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            ) : (
              <Crumb crumb={rootCrumb} current={crumbs.length === 1} onOpen={go} />
            ))}
            {folded.length > 0 && (
              <>
                <ChevronRight className="size-3.5 shrink-0 text-muted-foreground/60" aria-hidden />
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button type="button" className={cn(CRUMB, 'flex items-center')} aria-label={t('directoryBrowser.ancestors')}>
                      <MoreHorizontal className="size-4" aria-hidden />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start">
                    {folded.map((crumb) => (
                      <DropdownMenuItem key={crumb.path} onSelect={() => go(crumb.path)}>
                        <Folder aria-hidden />
                        {crumb.label}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              </>
            )}
            {trail.map((crumb, index) => (
              <Fragment key={crumb.path}>
                <ChevronRight className="size-3.5 shrink-0 text-muted-foreground/60" aria-hidden />
                <Crumb crumb={crumb} current={index === trail.length - 1} onOpen={go} />
              </Fragment>
            ))}
          </nav>
        </div>

        <form onSubmit={(event) => { event.preventDefault(); if (typed.trim()) { go(typed.trim()); setTyped(''); } }}>
          <Input
            ref={field}
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            aria-label={t(k('pathLabel'))}
            placeholder={t('directoryBrowser.pathPlaceholder')}
            className="h-8 text-[13px] md:text-[13px]"
            disabled={blocking}
          />
        </form>

        {error && (
          <p role="alert" className="m-0 text-[12px] text-destructive">{t(errorKey(error))}</p>
        )}

        <div ref={pane} tabIndex={-1} className="h-[min(340px,45vh)] overflow-y-auto rounded-md bg-muted/40 p-1 outline-none" aria-busy={loading}>
          {loading && !listing && (
            <div className="flex h-full items-center justify-center text-muted-foreground">
              <Loader2 className="size-4 animate-spin" aria-label={t(k('loading'))} />
            </div>
          )}
          {listing && nothing && (
            <p className="m-0 px-3 py-6 text-center text-[12px] text-muted-foreground">{t(k('empty'))}</p>
          )}
          <ul ref={list} className="m-0 list-none p-0" aria-label={t(k('listLabel'))}>
            {entries.map((entry) => (
              <li key={entry.path}>
                <button
                  type="button"
                  data-row={entry.path}
                  onClick={() => go(entry.path)}
                  className={cn(ROW, entry.hidden && 'text-muted-foreground')}
                >
                  <Folder className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="truncate">{entry.name}</span>
                </button>
              </li>
            ))}
            {files.map((entry) => (
              <li key={entry.path}>
                <button
                  type="button"
                  data-row={entry.path}
                  data-kind="file"
                  aria-pressed={entry.path === selected}
                  onClick={() => setSelected(entry.path)}
                  onDoubleClick={() => host.choose(entry.path)}
                  className={cn(
                    ROW,
                    entry.hidden && 'text-muted-foreground',
                    entry.path === selected && 'bg-primary/10 text-foreground hover:bg-primary/15 focus-visible:bg-primary/15',
                  )}
                >
                  <FileIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="truncate">{entry.name}</span>
                </button>
              </li>
            ))}
          </ul>
          {listing?.truncated && (
            <p className="m-0 px-2.5 py-2 text-[11px] text-muted-foreground">{t(k('truncated'))}</p>
          )}
        </div>

        <div className="flex items-center gap-2">
          <label className="flex items-center gap-2 text-[12px] text-muted-foreground">
            <Switch checked={showHidden} onCheckedChange={setShowHidden} />
            {t(k('showHidden'))}
          </label>
          <div className="ml-auto flex items-center gap-2">
            <Button variant="ghost" size="sm" onClick={host.cancel}>{t('directoryBrowser.cancel')}</Button>
            <Button
              size="sm"
              disabled={!listing || loading || (fileMode && !selected)}
              onClick={() => {
                if (fileMode) { if (selected) host.choose(selected); } else if (listing) host.choose(listing.path);
              }}
            >
              {t(k('choose'))}
            </Button>
          </div>
        </div>
      </div>
    </TooltipProvider>
  );
}

/** One level of the breadcrumb: a button to open it, plain text for the level on screen. */
function Crumb({ crumb, current, onOpen }: { crumb: PathCrumb; current: boolean; onOpen: (path: string) => void }): ReactElement {
  if (current) {
    return <span aria-current="location" className="min-w-0 truncate px-1.5 text-[13px] font-medium text-foreground">{crumb.label}</span>;
  }
  return (
    <button type="button" className={cn(CRUMB, 'truncate')} onClick={() => onOpen(crumb.path)}>
      {crumb.label}
    </button>
  );
}

type Request = { id: number; initialPath: string; mode: DirectoryPickMode };

/**
 * The frame of one folder request: a dialog named by the host whatever paints
 * inside, and the occupant of `directory.picker` — or the product's browser
 * while the slot is empty (settings module off, a page outside the bundled
 * halves), so a form never loses its picker.
 */
function DirectoryPickerHost({
  request, onChoose, onCancel,
}: {
  request: Request | null;
  onChoose: (id: number, path: string) => void;
  onCancel: (id: number) => void;
}): ReactElement {
  const claimed = useSlotEntries(DIRECTORY_PICKER_SLOT).length > 0;
  // The closing dialog keeps its last content through its exit animation; its
  // gestures no longer answer anything (`close` checks the open request).
  const last = useRef<Request | null>(null);
  if (request) last.current = request;
  const shown = request ?? last.current;
  const id = shown?.id ?? 0;
  const initialPath = shown?.initialPath ?? '';
  const mode = shown?.mode ?? DIRECTORY_MODE;
  // Bound to this request: a late call from an occupant of a request since
  // replaced must not answer the one now open.
  // File mode hands back only a file the daemon served for this request: an
  // occupant written for folders cannot answer a file request with a folder.
  // Kept by request id, not in the memo, which React may recompute at will.
  const servedRef = useRef<{ id: number; files: Set<string> }>({ id: 0, files: new Set() });
  if (servedRef.current.id !== id) servedRef.current = { id, files: new Set() };
  const value = useMemo<DirectoryBrowserValue>(() => {
    const served = servedRef.current.id === id ? servedRef.current.files : new Set<string>();
    const note = (out: DirectoryRead): DirectoryRead => {
      if (out.ok) {
        for (const file of out.listing.files ?? []) served.add(file.path);
        if (out.listing.selected) served.add(out.listing.selected);
      }
      return out;
    };
    return {
      mode: mode.kind,
      accept: mode.kind === 'file' ? mode.accept : [],
      initialPath,
      opening: () => openingListing(initialPath, fetch, mode).then(note),
      read: (path) => readDirectories(path, fetch, mode).then(note),
      choose: (path) => { if (mode.kind !== 'file' || served.has(path)) onChoose(id, path); },
      cancel: () => onCancel(id),
    };
  }, [id, initialPath, mode, onChoose, onCancel]);
  const fileMode = mode.kind === 'file';

  return (
    <Dialog open={request !== null} onOpenChange={(next) => { if (!next) onCancel(id); }}>
      <DialogContent className="flex max-h-[85vh] max-w-xl flex-col gap-3">
        <DialogTitle className="sr-only">{t(fileMode ? 'directoryBrowser.file.title' : 'directoryBrowser.title')}</DialogTitle>
        <DialogDescription className="sr-only">{t(fileMode ? 'directoryBrowser.file.description' : 'directoryBrowser.description')}</DialogDescription>
        {/* React bubbles through the portal: a form around the host (a project
            form) must not be submitted from inside the browser, whoever paints it. */}
        <div
          className="contents"
          onSubmit={(event) => { event.preventDefault(); event.stopPropagation(); }}
        >
          {shown && (
            <DirectoryBrowserProvider key={shown.id} value={value}>
              {claimed ? <SlotSingle name={DIRECTORY_PICKER_SLOT} /> : <ProductDirectoryBrowser />}
            </DirectoryBrowserProvider>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

type Pending = Request & { resolve: (pick: DirectoryPick) => void };

/**
 * `pick(current)` asks for a folder where the active daemon reads it; the
 * caller renders `dialog` once, anywhere in its tree (the dialog portals out).
 *
 * `pickFile(current, accept)` asks for a file of the active daemon's disk,
 * always through its browser: the native file dialogs are specific to their
 * form (an archive, an executable), so a caller that can use one on this
 * computer's daemon opens it itself and calls `pickFile` otherwise. `accept`
 * lists endings (`.tgz`), `[]` takes any file.
 *
 * One request at a time: a second `pick` while the browser is open settles the
 * first as `cancelled` and takes its place, and an unmount settles the open one
 * the same way — a caller awaiting a pick is never left hanging.
 */
export function useDirectoryPicker(): {
  pick: (current: string) => Promise<DirectoryPick>;
  pickFile: (current: string, accept?: readonly string[]) => Promise<DirectoryPick>;
  dialog: ReactElement;
} {
  const [request, setRequest] = useState<Request | null>(null);
  const pending = useRef<Pending | null>(null);
  const sequence = useRef(0);

  const settle = useCallback((outcome: DirectoryPick) => {
    const open = pending.current;
    if (!open) return;
    pending.current = null;
    open.resolve(outcome);
  }, []);

  useEffect(() => () => settle({ status: 'cancelled' }), [settle]);

  const open = useCallback((current: string, mode: DirectoryPickMode): Promise<DirectoryPick> => {
    settle({ status: 'cancelled' });
    return new Promise<DirectoryPick>((resolve) => {
      const next: Request = { id: ++sequence.current, initialPath: current, mode };
      pending.current = { ...next, resolve };
      setRequest(next);
    });
  }, [settle]);

  const pick = useCallback(async (current: string): Promise<DirectoryPick> => {
    const bridge = desktopBridge();
    if (directoryPickSource(bridge, activeMachineId()) === 'native') return pickDirectory(bridge, current);
    return open(current, DIRECTORY_MODE);
  }, [open]);

  const pickFile = useCallback(
    (current: string, accept: readonly string[] = []): Promise<DirectoryPick> => open(current, { kind: 'file', accept }),
    [open],
  );

  const close = useCallback((id: number, outcome: DirectoryPick) => {
    if (pending.current?.id !== id) return;
    settle(outcome);
    setRequest(null);
  }, [settle]);
  const onChoose = useCallback((id: number, path: string) => close(id, { status: 'chosen', path }), [close]);
  const onCancel = useCallback((id: number) => close(id, { status: 'cancelled' }), [close]);

  const dialog = <DirectoryPickerHost request={request} onChoose={onChoose} onCancel={onCancel} />;
  return { pick, pickFile, dialog };
}

/** The toast every caller shows for a pick that did not land. */
export function reportDirectoryPick(pick: DirectoryPick): void {
  if (pick.status === 'unavailable') toast(t('editPage.directoryPickerUnavailable'));
  else if (pick.status === 'failed') toast.error(t('editPage.directoryPickerFailed'));
}
