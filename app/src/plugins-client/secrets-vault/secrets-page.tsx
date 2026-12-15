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

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { toast } from 'sonner';
import { confirmAction } from '@/components/confirm-dialog/confirm-dialog-context';
import { refreshBackendCatalog } from '@/lib/backends';
import { t } from '@/lib/i18n';
import { sharedGet } from '@/lib/shared-read';
import {
  grantableBackends,
  groupSecrets,
  pluginGrantRequest,
  type AttentionItem,
  type SecretGroup,
  type SecretSummary,
} from '@/lib/secrets';
import { deleteRow, listBackendRows, listSecretRows } from './api';
import { ApartDialog } from './apart-dialog';
import { ConditionDialog, type ConditionRequest } from './condition-dialog';
import { EMPTY_ENV, type VaultEnv } from './env';
import { NewSecretDialog } from './new-secret-dialog';
import { PluginGrantDialog } from './plugin-grant-dialog';
import { ReplaceDialog } from './replace-dialog';
import { RevealDialog } from './reveal-dialog';
import { SecretList } from './secret-list';
import { SecretSheet, valueTitle } from './secret-sheet';
import { useRun } from './use-run';
import { ValueDialog } from './value-dialog';

type Project = { slug: string; name?: string };
type Agent = { name: string };
type Plugin = { id: string; label: string | null };

/** `footer` ends the list (not a secret's sheet), in the list's own column. */
export function SecretsClient({ footer }: { footer?: React.ReactNode } = {}): React.ReactElement {
  const [secrets, setSecrets] = useState<SecretSummary[]>([]);
  const [env, setEnv] = useState<VaultEnv>(EMPTY_ENV);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [replacing, setReplacing] = useState<{ id: string; name: string; label: string } | null>(null);
  const [revealing, setRevealing] = useState<{ id: string; name: string } | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [apart, setApart] = useState<string | null>(null);
  const [condition, setCondition] = useState<{ name: string; kind?: ConditionRequest['kind']; rowId?: string } | null>(null);
  const router = useRouter();
  const searchParams = useSearchParams();
  const selected = searchParams?.get('secret') ?? null;
  // A plugin consent card lands here (`?grant=<NAME>&plugin=<id>`, TODO #597).
  const grantRequest = useMemo(
    () => (searchParams ? pluginGrantRequest(searchParams) : null),
    [searchParams],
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
      const [rp, ra, rg, backendRows] = await Promise.all([
        fetch('/api/ui/projects', { cache: 'no-store' }),
        sharedGet('/api/ui/agents'),
        fetch('/api/ui/plugins', { cache: 'no-store' }),
        listBackendRows(),
      ]);
      const jp = rp.ok ? ((await rp.json()) as { projects?: Project[] }) : {};
      const ja = ra.ok ? ((await ra.json()) as { agents?: Agent[] }) : {};
      const jg = rg.ok ? ((await rg.json()) as { plugins?: (Plugin & { source?: string })[] }) : {};
      const backends = grantableBackends(backendRows.installed, backendRows.catalogue);
      const names = new Map(backends.map((b) => [b.value, b.label]));
      setEnv({
        projects: jp.projects ?? [],
        agents: ja.agents ?? [],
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
  const group: SecretGroup | null = selected ? groups.find((g) => g.name === selected) ?? null : null;
  const rowById = (id: string | null): SecretSummary | null => secrets.find((s) => s.id === id) ?? null;

  const open = (name: string): void => router.push(`/secrets?secret=${encodeURIComponent(name)}`);
  const back = (): void => router.push('/secrets');

  async function deleteGroup(target: SecretGroup): Promise<void> {
    const ok = await confirmAction({
      title: t('secretsPage.confirmDelete', { name: target.name }),
      confirmLabel: t('confirmDialog.delete'),
      destructive: true,
    });
    if (!ok) return;
    const done = await run.run(async () => {
      for (const row of target.rows) await deleteRow(row.id);
    });
    if (done) {
      refreshBackendCatalog();
      back();
    }
  }

  const conditionRequest = useMemo<ConditionRequest | null>(() => {
    const target = condition ? groups.find((g) => g.name === condition.name) : undefined;
    if (!condition || !target) return null;
    return { group: target, kind: condition.kind, row: target.rows.find((r) => r.id === condition.rowId) };
  }, [condition, groups]);

  const extend = (item: AttentionItem): void => setCondition({ name: item.group.name, kind: 'expires_at', rowId: item.row.id });

  return (
    <div className="mt-2">
      {selected && !loading && !group ? (
        <p className="mx-auto max-w-3xl text-[13.5px] text-muted-foreground">
          {t('secretsPage.gone', { name: selected })}{' '}
          <button type="button" className="text-primary hover:underline" onClick={back}>{t('secretsPage.title')}</button>
        </p>
      ) : group ? (
        <SecretSheet
          group={group}
          env={env}
          run={run}
          onBack={back}
          onReplace={(row) => setReplacing({ id: row.id, name: row.name, label: valueTitle(row) })}
          onReveal={(row) => setRevealing({ id: row.id, name: row.name })}
          onEditRow={(row) => setEditingId(row.id)}
          onAddApart={() => setApart(group.name)}
          onAddCondition={(request) => setCondition({ name: request.group.name, kind: request.kind })}
          onDelete={() => void deleteGroup(group)}
        />
      ) : (
        <SecretList groups={groups} env={env} loading={loading} onOpen={open} onNew={() => setCreating(true)} onExtend={extend} footer={footer} />
      )}

      <NewSecretDialog
        open={creating}
        run={run}
        onClose={() => setCreating(false)}
        onCreated={(name) => {
          setCreating(false);
          open(name);
        }}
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
