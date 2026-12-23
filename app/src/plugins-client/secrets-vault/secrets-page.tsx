'use client';

/**
 * Secrets vault, write-only by default (spec `docs/SECRETS-VAULT.md` §9.2).
 *
 * The value input is empty on load, always — an existing secret is changed
 * through *Replace the value*, never by seeing what is stored. Reading it again
 * is a separate gesture (*Show*, `reveal-dialog.tsx`): account password, value
 * kept in that dialog's state only and wiped on close. The list and the sheet
 * never hold a value.
 *
 * This file loads the vault and routes between the list and the sheet of one
 * name (`?secret=<NAME>`); every derivation lives in `@/lib/secrets` so it can
 * be tested without a DOM.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { toast } from 'sonner';
import { t } from '@/lib/i18n';
import { sharedGet } from '@/lib/shared-read';
import {
  grantableBackends,
  groupSecrets,
  pluginGrantRequest,
  type SecretSummary,
} from '@/lib/secrets';
import {
  buildItems,
  folderGroups,
  inFolder,
  searchItems,
  whoLine,
  type FolderId,
  type VaultItem,
  type WorkspaceRef,
} from '@/lib/secrets-vault-view';
import { listBackendRows, listSecretRows } from './api';
import { ApartDialog } from './apart-dialog';
import { ConditionDialog, type ConditionRequest } from './condition-dialog';
import { EMPTY_ENV, type VaultEnv } from './env';
import { ImportDialog } from './import-dialog';
import { NewSecretDialog } from './new-secret-dialog';
import { PluginGrantDialog } from './plugin-grant-dialog';
import { ReplaceDialog } from './replace-dialog';
import { RevealDialog } from './reveal-dialog';
import { FolderSelect, SecretFolders, SecretItems } from './secret-list';
import { SecretSheet, valueTitle } from './secret-sheet';
import { useRun } from './use-run';
import { ValueDialog } from './value-dialog';

type Project = { slug: string; name?: string; workspace?: string | null };
type Agent = { name: string; project?: string | null };
type Plugin = { id: string; label: string | null };

/** `footer` ends the folders column. `compact` (Settings, a narrow column) shows
 *  one column at a time: folders and items, or the sheet of one value. It sits
 *  over another page, so it keeps what is open to itself: the page behind only
 *  gives way to the full page when asked to (`ExpandButton`). */
export function SecretsClient({ footer, compact = false }: { footer?: React.ReactNode; compact?: boolean } = {}): React.ReactElement {
  const [secrets, setSecrets] = useState<SecretSummary[]>([]);
  const [env, setEnv] = useState<VaultEnv>(EMPTY_ENV);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [importing, setImporting] = useState(false);
  const [replacing, setReplacing] = useState<{ id: string; name: string; label: string } | null>(null);
  const [revealing, setRevealing] = useState<{ id: string; name: string } | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [apart, setApart] = useState<string | null>(null);
  const [condition, setCondition] = useState<{ name: string; kind?: ConditionRequest['kind']; rowId?: string } | null>(null);
  const router = useRouter();
  const searchParams = useSearchParams();
  const [openHere, setOpenHere] = useState<{ id?: string; name?: string } | null>(null);
  const selected = compact ? openHere?.name ?? null : searchParams?.get('secret') ?? null;
  // A plugin consent card lands here (`?grant=<NAME>&plugin=<id>`, TODO #597).
  const grantRequest = useMemo(
    () => (searchParams && !compact ? pluginGrantRequest(searchParams) : null),
    [searchParams, compact],
  );

  const load = useCallback(async () => {
    try {
      setSecrets(await listSecretRows());
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);
  const run = useRun(load);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    void (async () => {
      const [rp, ra, rg, backendRows, rw] = await Promise.all([
        fetch('/api/ui/projects', { cache: 'no-store' }),
        sharedGet('/api/ui/agents'),
        fetch('/api/ui/plugins', { cache: 'no-store' }),
        listBackendRows(),
        // Only groups the folders: a refusal leaves them flat.
        fetch('/api/ui/workspaces', { cache: 'no-store' }).catch(() => null),
      ]);
      const jp = rp.ok ? ((await rp.json()) as { projects?: Project[] }) : {};
      const jw = rw?.ok ? ((await rw.json().catch(() => ({}))) as { workspaces?: WorkspaceRef[] }) : {};
      const ja = ra.ok ? ((await ra.json()) as { agents?: Agent[] }) : {};
      const jg = rg.ok ? ((await rg.json()) as { plugins?: (Plugin & { source?: string })[] }) : {};
      const backends = grantableBackends(backendRows.installed, backendRows.catalogue);
      const names = new Map(backends.map((b) => [b.value, b.label]));
      setEnv({
        projects: jp.projects ?? [],
        workspaces: (jw.workspaces ?? []).map((w) => ({ slug: w.slug, name: w.name, color: w.color ?? null })),
        agents: (ja.agents ?? []).map((a) => ({ name: a.name, project: a.project ?? null })),
        // Bundled modules are product code: they never ask the vault by grant.
        plugins: (jg.plugins ?? [])
          .filter((p) => p.source === 'third-party')
          .map((p) => ({ id: p.id, label: p.label ?? null })),
        backends,
        backendName: (id) => names.get(id) ?? id,
      });
    })();
  }, []);

  const groups = useMemo(() => groupSecrets(secrets), [secrets]);
  const items = useMemo(() => buildItems(groups, env.agents), [groups, env.agents]);
  const folderTree = useMemo(
    () => folderGroups(items, new Map(env.projects.map((p) => [p.slug, p.workspace ?? null])), env.workspaces),
    [items, env.projects, env.workspaces],
  );
  const existingNames = useMemo(() => new Set(groups.map((g) => g.name)), [groups]);
  const [folder, setFolder] = useState<FolderId>('all');
  const [query, setQuery] = useState('');
  const rowById = (id: string | null): SecretSummary | null => secrets.find((s) => s.id === id) ?? null;
  // `?id=<row>` opens one value; `?secret=<NAME>` (links from chats and sheets) opens its shared value, else its first.
  const selectedId = compact ? openHere?.id ?? null : searchParams?.get('id') ?? null;
  const item: VaultItem | null =
    (selectedId ? items.find((i) => i.row.id === selectedId) : null) ??
    (selected ? items.find((i) => i.row.name === selected && i.row === i.group.general) ?? items.find((i) => i.row.name === selected) : null) ??
    null;
  const sentence = (i: VaultItem): string => whoLine(i, t, env.backendName);
  const shown = useMemo(
    () => searchItems(items.filter((i) => inFolder(i, folder)), query, (i) => whoLine(i, t, env.backendName)),
    [items, folder, query, env.backendName],
  );
  const folderTitle =
    folder === 'all' ? t('secretsPage.vault.folder.all')
      : folder === 'todo' ? t('secretsPage.vault.folder.todo')
        : folder === 'everyone' ? t('secretsPage.vault.who.everyone')
          : folder === 'none' ? t('secretsPage.vault.who.nobody')
            : folder === 'plugins' ? t('secretsPage.vault.folder.plugins')
              : t('secretsPage.vault.who.project', { name: folder.slice('project:'.length) });

  const openItem = (i: VaultItem): void => {
    if (compact) setOpenHere({ id: i.row.id });
    else router.push(`/secrets?id=${encodeURIComponent(i.row.id)}`);
  };
  const openName = (name: string): void => {
    if (compact) setOpenHere({ name });
    else router.push(`/secrets?secret=${encodeURIComponent(name)}`);
  };
  const back = (): void => {
    if (compact) setOpenHere(null);
    else router.push('/secrets');
  };
  const root = useRef<HTMLDivElement>(null);
  useListPlace(root, compact ? item?.row.id ?? null : null);

  const conditionRequest = useMemo<ConditionRequest | null>(() => {
    const target = condition ? groups.find((g) => g.name === condition.name) : undefined;
    if (!condition || !target) return null;
    return { group: target, kind: condition.kind, row: target.rows.find((r) => r.id === condition.rowId) };
  }, [condition, groups]);

  // While a sheet is open, the other columns stay on a wide page and give way elsewhere.
  const hideWide = compact ? 'hidden' : 'hidden lg:block';

  return (
    <div ref={root} className="flex h-full min-h-0 flex-col">
      {/* Folders, items, the sheet of one value: a password manager's three columns. Narrow, the sheet replaces the rest. */}
      {/* Stacked, the rows keep their own height: a short list leaves no gap above it. */}
      <div className={`grid min-h-0 flex-1 content-start gap-3 ${compact ? '' : 'lg:content-normal lg:grid-cols-[13rem_minmax(0,1fr)_minmax(22rem,26rem)]'}`}>
        {/* Settings names the page itself, and has no folder column. */}
        <div className={compact ? 'hidden' : `min-w-0 ${item ? hideWide : ''}`}>
          <h1 className="m-0 mb-4 px-2.5 text-[18px] font-semibold">{t('secretsPage.title')}</h1>
          {/* Narrow, the folders are the select at the top of the list. */}
          <div className="hidden lg:block">
            <SecretFolders items={items} groups={folderTree} folder={folder} onFolder={setFolder} />
          </div>
          {footer ? <div className="mt-8 px-2.5" data-secrets-footer>{footer}</div> : null}
        </div>
        <div className={`min-h-0 min-w-0 overflow-auto rounded-2xl bg-card ${item ? hideWide : ''}`}>
          <SecretItems
            items={shown}
            title={folderTitle}
            query={query}
            onQuery={setQuery}
            selected={item?.row.id ?? null}
            loading={loading}
            empty={!loading && secrets.length === 0}
            onOpen={openItem}
            onNew={() => setCreating(true)}
            onImport={() => setImporting(true)}
            sentence={sentence}
            picker={<FolderSelect items={items} groups={folderTree} folder={folder} onFolder={setFolder} />}
            pickerOnly={compact}
            onExpand={compact ? () => router.push('/secrets') : undefined}
          />
        </div>
        <aside className={`min-h-0 min-w-0 overflow-auto rounded-2xl bg-card px-5 py-5 ${item ? '' : compact ? 'hidden' : 'hidden lg:block'}`} data-secret-panel>
          {item ? (
            <SecretSheet
              item={item}
              env={env}
              run={run}
              onClose={back}
              backLabel={compact ? folderTitle : undefined}
              onExpand={compact ? () => router.push(`/secrets?id=${encodeURIComponent(item.row.id)}`) : undefined}
              onReplace={(row) => setReplacing({ id: row.id, name: row.name, label: valueTitle(row) })}
              onReveal={(row) => setRevealing({ id: row.id, name: row.name })}
              onEditAccess={(row) => setEditingId(row.id)}
              onCondition={(request) => setCondition({ name: request.group.name, kind: request.kind, rowId: request.row?.id })}
              onAddApart={(g) => setApart(g.name)}
              onDeleted={back}
            />
          ) : (selected || selectedId) && !loading ? (
            <p className="m-0 text-[13.5px] text-muted-foreground">{t('secretsPage.gone', { name: selected ?? '' })}</p>
          ) : (
            <p className="m-0 text-[13px] text-muted-foreground">{t('secretsPage.vault.pick')}</p>
          )}
        </aside>
      </div>

      <NewSecretDialog
        open={creating}
        run={run}
        onClose={() => setCreating(false)}
        onCreated={(name) => {
          setCreating(false);
          openName(name);
        }}
      />
      <ImportDialog
        open={importing}
        env={env}
        existing={existingNames}
        run={run}
        onClose={() => setImporting(false)}
      />
      <ReplaceDialog target={replacing} run={run} onClose={() => setReplacing(null)} />
      <RevealDialog secret={revealing} onClose={() => setRevealing(null)} />
      <ValueDialog
        row={rowById(editingId)}
        title={rowById(editingId) ? valueTitle(rowById(editingId)!) : ''}
        env={env}
        run={run}
        onClose={() => setEditingId(null)}
        onReplace={(row) => setReplacing({ id: row.id, name: row.name, label: valueTitle(row) })}
        onReveal={(row) => setRevealing({ id: row.id, name: row.name })}
        onDeleted={() => setEditingId(null)}
      />
      <ApartDialog group={groups.find((g) => g.name === apart) ?? null} env={env} run={run} onClose={() => setApart(null)} />
      <ConditionDialog request={conditionRequest} env={env} run={run} onClose={() => setCondition(null)} />

      <PluginGrantDialog
        request={grantRequest}
        pluginLabel={env.plugins.find((p) => p.id === grantRequest?.plugin)?.label ?? null}
        onClose={() => router.replace('/secrets')}
        onGranted={() => {
          router.replace('/secrets');
          void load();
        }}
      />
    </div>
  );
}

/**
 * One column at a time, the list and the sheet share the scroll of the frame
 * around them: a sheet opens at its top, and closing it gives the list back
 * where it was, with the focus on the row that was open.
 */
function useListPlace(root: React.RefObject<HTMLDivElement | null>, openId: string | null): void {
  const place = useRef<{ scroller: HTMLElement | null; top: number; row: HTMLElement | null } | null>(null);
  // Read while the list is still on screen: once the sheet replaces it, the scroll is already clamped.
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const onClick = (e: MouseEvent): void => {
      const row = (e.target as HTMLElement).closest<HTMLElement>('[data-secret-item]');
      if (!row) return;
      let scroller = el.parentElement;
      while (scroller && !/auto|scroll/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
      place.current = { scroller, top: scroller?.scrollTop ?? 0, row };
    };
    el.addEventListener('click', onClick, true);
    return () => el.removeEventListener('click', onClick, true);
  }, [root]);
  useLayoutEffect(() => {
    const at = place.current;
    if (!at) return;
    if (openId) {
      if (at.scroller) at.scroller.scrollTop = 0;
      root.current?.querySelector<HTMLElement>('[data-secret-back]')?.focus({ preventScroll: true });
      return;
    }
    place.current = null;
    if (at.scroller) at.scroller.scrollTop = at.top;
    at.row?.focus({ preventScroll: true });
  }, [root, openId]);
}
