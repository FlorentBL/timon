'use client';

/**
 * The left two columns of the Secrets page (mock-up v4): folders, then the
 * items of the open folder, one per value, each saying who can use it. Colour
 * is the theme's tokens only; `primary` marks what asks for an action.
 */
import { useEffect, useRef } from 'react';
import { AlertCircle, Ban, FileUp, Folder, Lock, Plus, Puzzle, Search, Users } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { t } from '@/lib/i18n';
import {
  inFolder,
  projectFolders,
  tileOf,
  type FolderId,
  type ItemAlert,
  type VaultItem,
} from '@/lib/secrets-vault-view';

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

export function SecretFolders({
  items,
  folder,
  onFolder,
}: {
  items: VaultItem[];
  folder: FolderId;
  onFolder: (folder: FolderId) => void;
}): React.ReactElement {
  const count = (f: FolderId): number => items.filter((i) => inFolder(i, f)).length;
  const entry = (id: FolderId, icon: React.ReactNode, label: string): React.ReactElement | null => {
    const n = count(id);
    if (n === 0 && id !== 'all' && id !== 'everyone') return null;
    return (
      <button
        key={id}
        type="button"
        onClick={() => onFolder(id)}
        aria-current={folder === id ? 'page' : undefined}
        className={`flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] ${
          folder === id ? 'bg-card font-medium text-foreground' : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground'
        }`}
        data-secrets-folder={id}
      >
        <span className="shrink-0 [&>svg]:h-3.5 [&>svg]:w-3.5">{icon}</span>
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <span className="text-[12px] tabular-nums text-muted-foreground">{n}</span>
      </button>
    );
  };
  return (
    <nav aria-label={t('secretsPage.vault.folders')} className="flex flex-col gap-0.5">
      {entry('all', <Lock />, t('secretsPage.vault.folder.all'))}
      {entry('todo', <AlertCircle />, t('secretsPage.vault.folder.todo'))}
      <div className="mx-2.5 mb-1 mt-5 text-[11.5px] font-medium text-muted-foreground">{t('secretsPage.vault.whoCanUse')}</div>
      {entry('everyone', <Users />, t('secretsPage.vault.who.everyone'))}
      {projectFolders(items).map((slug) => entry(`project:${slug}`, <Folder />, slug))}
      {entry('plugins', <Puzzle />, t('secretsPage.vault.folder.plugins'))}
      {entry('none', <Ban />, t('secretsPage.vault.who.nobody'))}
    </nav>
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
        <Button size="sm" className="h-9 shrink-0 gap-1.5 rounded-lg px-3.5" onClick={onNew}>
          <Plus className="h-3.5 w-3.5" />
          {t('secretsPage.new')}
        </Button>
      </div>
      <div className="px-6 pb-2 pt-1.5 text-[12px] text-muted-foreground">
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
