'use client';

/**
 * The left two columns of the Secrets page (mock-up v4): folders, then the
 * items of the open folder, one per value, each saying who can use it. Colour
 * is the theme's tokens only; `primary` marks what asks for an action.
 */
import { useEffect, useRef, useState } from 'react';
import { AlertCircle, Ban, ChevronRight, FileUp, Folder, Lock, Maximize2, Plus, Puzzle, Search, Users } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { t } from '@/lib/i18n';
import { machineScopedStorage } from '@/lib/machines/machine-storage';
import {
  groupKey,
  groupOpen,
  inFolder,
  projectFolders,
  tileOf,
  type FolderGroup,
  type FolderId,
  type ItemAlert,
  type VaultItem,
} from '@/lib/secrets-vault-view';
import { SELECT_CLASS } from './recipient-picker';

export function Tile({ name, large = false }: { name: string; large?: boolean }): React.ReactElement {
  return (
    <span
      aria-hidden
      className={`grid shrink-0 place-items-center bg-muted font-semibold tracking-wide text-muted-foreground ${
        large ? 'h-11 w-11 rounded-xl text-[12.5px]' : 'h-9 w-9 rounded-lg text-[11px]'
      }`}
    >
      {tileOf(name)}
    </span>
  );
}

/** The short word on the right of an item that asks for something. */
export function alertTag(alert: ItemAlert): string {
  if (alert.kind === 'expiring') return t('secretsPage.vault.tag.expiring', { count: alert.days });
  if (alert.kind === 'expired') return t('secretsPage.vault.tag.expired');
  if (alert.kind === 'unopened') return t('secretsPage.vault.tag.unopened');
  if (alert.kind === 'unused') return alert.never ? t('secretsPage.vault.tag.neverUsed') : t('secretsPage.vault.tag.unused', { count: alert.days });
  if (alert.kind === 'stale') return t('secretsPage.vault.tag.stale');
  return t('secretsPage.vault.tag.unusable');
}

/** Advice reads quieter than what blocks: muted, not the action colour. */
export function alertTone(alert: ItemAlert): string {
  if (alert.kind === 'unusable' || alert.kind === 'expired') return 'text-destructive';
  if (alert.kind === 'unused' || alert.kind === 'stale') return 'text-muted-foreground';
  return 'text-primary';
}

/** The name of a folder, as its entry and the list's title say it. */
export function folderLabel(folder: FolderId): string {
  if (folder === 'all') return t('secretsPage.vault.folder.all');
  if (folder === 'todo') return t('secretsPage.vault.folder.todo');
  if (folder === 'everyone') return t('secretsPage.vault.who.everyone');
  if (folder === 'none') return t('secretsPage.vault.who.nobody');
  if (folder === 'plugins') return t('secretsPage.vault.folder.plugins');
  return folder.slice('project:'.length);
}

const FOLDS_KEY = 'timon.secrets.folder-folds';

/** What the operator folded or unfolded, kept in this browser for this machine. */
function useFolds(): [Record<string, boolean>, (key: string, open: boolean) => void] {
  const [chosen, setChosen] = useState<Record<string, boolean>>({});
  // Read after mounting: there is no `localStorage` during the server render.
  useEffect(() => {
    try {
      const raw = machineScopedStorage(window.localStorage).getItem(FOLDS_KEY);
      if (raw) setChosen(JSON.parse(raw) as Record<string, boolean>);
    } catch {
      /* an unreadable choice falls back to the default */
    }
  }, []);
  const set = (key: string, open: boolean): void => {
    setChosen((prev) => {
      const next = { ...prev, [key]: open };
      try {
        machineScopedStorage(window.localStorage).setItem(FOLDS_KEY, JSON.stringify(next));
      } catch {
        /* private browsing: the fold holds until the page closes */
      }
      return next;
    });
  };
  return [chosen, set];
}

/** The folders whose entry shows: every one that holds something, plus "all" and "All agents". */
function shown(items: readonly VaultItem[], id: FolderId): boolean {
  return id === 'all' || id === 'everyone' || items.some((i) => inFolder(i, id));
}

export function SecretFolders({
  items,
  groups,
  folder,
  onFolder,
}: {
  items: VaultItem[];
  /** The project folders by workspace, or null to list them flat. */
  groups: FolderGroup[] | null;
  folder: FolderId;
  onFolder: (folder: FolderId) => void;
}): React.ReactElement {
  const [chosen, setFold] = useFolds();
  const projectCount = projectFolders(items).length;
  const count = (f: FolderId): number => items.filter((i) => inFolder(i, f)).length;
  const entry = (id: FolderId, icon: React.ReactNode, label: string, inset = false): React.ReactElement | null => {
    if (!shown(items, id)) return null;
    return (
      <button
        key={id}
        type="button"
        onClick={() => onFolder(id)}
        aria-current={folder === id ? 'page' : undefined}
        className={`flex h-8 w-full items-center gap-2.5 rounded-lg text-left text-[13px] ${inset ? 'pl-7 pr-2.5' : 'px-2.5'} ${
          folder === id ? 'bg-card font-medium text-foreground' : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground'
        }`}
        data-secrets-folder={id}
      >
        <span className="shrink-0 [&>svg]:h-3.5 [&>svg]:w-3.5">{icon}</span>
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <span className="text-[12px] tabular-nums text-muted-foreground">{count(id)}</span>
      </button>
    );
  };
  const group = (g: FolderGroup): React.ReactElement => {
    const key = groupKey(g);
    const open = groupOpen(g, folder, chosen, projectCount);
    const name = g.workspace?.name ?? t('secretsPage.vault.folder.unsorted');
    return (
      <div key={key} data-secrets-workspace={key}>
        <button
          type="button"
          onClick={() => setFold(key, !open)}
          aria-expanded={open}
          className="flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] text-muted-foreground hover:bg-muted/60 hover:text-foreground"
        >
          <ChevronRight className={`h-3.5 w-3.5 shrink-0 transition-transform ${open ? 'rotate-90' : ''}`} aria-hidden />
          <span
            aria-hidden
            className="h-2 w-2 shrink-0 rounded-full bg-muted-foreground/50"
            // The workspace's own colour, as on the Projects page.
            style={g.workspace?.color ? { backgroundColor: g.workspace.color } : undefined}
          />
          <span className="min-w-0 flex-1 truncate">{name}</span>
          <span className="text-[12px] tabular-nums">{g.count}</span>
        </button>
        {open ? g.projects.map((slug) => entry(`project:${slug}`, <Folder />, slug, true)) : null}
      </div>
    );
  };
  return (
    <nav aria-label={t('secretsPage.vault.folders')} className="flex flex-col gap-0.5">
      {entry('all', <Lock />, t('secretsPage.vault.folder.all'))}
      {entry('todo', <AlertCircle />, t('secretsPage.vault.folder.todo'))}
      <div className="mx-2.5 mb-1 mt-5 text-[11.5px] font-medium text-muted-foreground">{t('secretsPage.vault.whoCanUse')}</div>
      {entry('everyone', <Users />, t('secretsPage.vault.who.everyone'))}
      {groups ? groups.map(group) : projectFolders(items).map((slug) => entry(`project:${slug}`, <Folder />, slug))}
      {entry('plugins', <Puzzle />, t('secretsPage.vault.folder.plugins'))}
      {entry('none', <Ban />, t('secretsPage.vault.who.nobody'))}
    </nav>
  );
}

/**
 * The same folders as one native select, where a column would push the list
 * down: a phone, or the one-column page of Settings.
 */
export function FolderSelect({
  items,
  groups,
  folder,
  onFolder,
}: {
  items: VaultItem[];
  groups: FolderGroup[] | null;
  folder: FolderId;
  onFolder: (folder: FolderId) => void;
}): React.ReactElement {
  const option = (id: FolderId): React.ReactElement | null =>
    shown(items, id) ? (
      <option key={id} value={id}>
        {`${folderLabel(id)} (${items.filter((i) => inFolder(i, id)).length})`}
      </option>
    ) : null;
  const projects = (slugs: string[]): (React.ReactElement | null)[] => slugs.map((s) => option(`project:${s}`));
  return (
    <select
      className={`${SELECT_CLASS} w-full`}
      aria-label={t('secretsPage.vault.folders')}
      value={folder}
      onChange={(e) => onFolder(e.target.value as FolderId)}
      data-secrets-folder-select
    >
      {option('all')}
      {option('todo')}
      <optgroup label={t('secretsPage.vault.whoCanUse')}>
        {option('everyone')}
        {groups ? null : projects(projectFolders(items))}
        {option('plugins')}
        {option('none')}
      </optgroup>
      {groups?.map((g) => (
        <optgroup key={groupKey(g)} label={g.workspace?.name ?? t('secretsPage.vault.folder.unsorted')}>
          {projects(g.projects)}
        </optgroup>
      ))}
    </select>
  );
}

/** Settings → the Secrets page, which no menu lists: the list and the sheet both carry it. */
export function ExpandButton({ onClick }: { onClick: () => void }): React.ReactElement {
  return (
    <Button
      size="sm"
      variant="ghost"
      className="h-9 w-9 shrink-0 rounded-lg p-0 text-muted-foreground hover:text-foreground"
      title={t('secretsPage.vault.expand')}
      aria-label={t('secretsPage.vault.expand')}
      onClick={onClick}
      data-secrets-expand
    >
      <Maximize2 className="h-4 w-4" />
    </Button>
  );
}

export function SecretItems({
  items,
  title,
  query,
  onQuery,
  selected,
  loading,
  empty,
  onOpen,
  onNew,
  onImport,
  sentence,
  picker,
  pickerOnly = false,
  onExpand,
}: {
  items: VaultItem[];
  title: string;
  query: string;
  onQuery: (query: string) => void;
  /** Id of the value whose sheet is open. */
  selected: string | null;
  loading: boolean;
  /** The vault holds nothing yet. */
  empty: boolean;
  onOpen: (item: VaultItem) => void;
  onNew: () => void;
  onImport: () => void;
  sentence: (item: VaultItem) => string;
  /** The folders as a select, shown where the folder column is not. */
  picker?: React.ReactNode;
  /** No folder column at any width (Settings): the select always shows. */
  pickerOnly?: boolean;
  /** Opens the full page, from where the list shows in a smaller frame (Settings). */
  onExpand?: () => void;
}): React.ReactElement {
  const search = useRef<HTMLInputElement>(null);
  // `/` puts the cursor in the search box.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const target = e.target as HTMLElement | null;
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
      if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
      e.preventDefault();
      search.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className="flex min-w-0 flex-col">
      <div className="sticky top-0 z-[1] flex items-center gap-2.5 bg-card px-4 pb-2.5 pt-4">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <input
            ref={search}
            value={query}
            onChange={(e) => onQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                onQuery('');
                e.currentTarget.blur();
              }
            }}
            placeholder={t('secretsPage.vault.search')}
            aria-label={t('secretsPage.vault.search')}
            className="h-9 w-full rounded-lg bg-muted pl-8 pr-3 text-[13px] outline-none [@media_(pointer:coarse)]:text-[16px] placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring"
          />
        </div>
        <Button
          size="sm"
          variant="ghost"
          className="h-9 w-9 shrink-0 rounded-lg p-0 text-muted-foreground hover:text-foreground"
          title={t('secretsPage.import.button')}
          aria-label={t('secretsPage.import.button')}
          onClick={onImport}
          data-secrets-import-open
        >
          <FileUp className="h-4 w-4" />
        </Button>
        {onExpand ? <ExpandButton onClick={onExpand} /> : null}
        <Button size="sm" className="h-9 shrink-0 gap-1.5 rounded-lg px-3.5" onClick={onNew}>
          <Plus className="h-3.5 w-3.5" />
          {t('secretsPage.new')}
        </Button>
      </div>
      {picker ? <div className={`px-4 pb-2 pt-0.5 ${pickerOnly ? '' : 'lg:hidden'}`}>{picker}</div> : null}
      <div className={`px-6 pb-2 pt-1.5 text-[12px] text-muted-foreground ${picker ? (pickerOnly ? 'hidden' : 'hidden lg:block') : ''}`}>
        {title} · <span className="tabular-nums">{items.length}</span>
      </div>
      {loading ? (
        <p className="px-6 py-4 text-[13px] text-muted-foreground">{t('common.loading')}</p>
      ) : empty ? (
        <p className="px-6 py-4 text-[13.5px] text-muted-foreground">{t('secretsPage.empty')}</p>
      ) : items.length === 0 ? (
        <p className="px-6 py-4 text-[13px] text-muted-foreground">{t('secretsPage.noMatch')}</p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-0.5 px-2 pb-4">
          {items.map((item) => (
            <li key={item.row.id}>
              <button
                type="button"
                onClick={() => onOpen(item)}
                aria-current={item.row.id === selected ? 'true' : undefined}
                className={`flex w-full items-center gap-3 rounded-xl px-4 py-2.5 text-left ${
                  item.row.id === selected ? 'bg-muted' : 'hover:bg-muted/50'
                }`}
                data-secret-item={item.row.name}
              >
                <Tile name={item.row.name} />
                <span className="min-w-0 flex-1">
                  {/* code-font: an environment variable name */}
                  <span className="block truncate font-mono text-[12.5px]">{item.row.name}</span>
                  <span className="block truncate text-[12px] text-muted-foreground">{sentence(item)}</span>
                </span>
                {item.alert ? (
                  <span className={`shrink-0 whitespace-nowrap text-[11.5px] ${alertTone(item.alert)}`}>
                    {alertTag(item.alert)}
                  </span>
                ) : null}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
