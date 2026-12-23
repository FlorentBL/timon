'use client';

import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { confirmAction } from '@/components/confirm-dialog/confirm-dialog-context';
import { Input } from '@/components/ui/input';
import { responseErrorMessage } from '@/lib/api-error';
import { t } from '@/lib/i18n';

export interface VaultSummary {
  id: string;
  name: string;
  path: string;
  exclude: string[];
  reachable: boolean;
}

export const ALL_VAULTS = 'all';

interface VaultList {
  vaults: VaultSummary[];
  defaultExclude: string[];
}

export async function fetchVaults(): Promise<VaultList | null> {
  try {
    const res = await fetch('/api/ui/vault/vaults', { cache: 'no-store' });
    if (!res.ok) return null;
    return (await res.json()) as VaultList;
  } catch {
    return null;
  }
}

function parseExclude(text: string): string[] {
  return text.split(/[\n,]/).map((s) => s.trim()).filter(Boolean);
}

interface Props {
  /** Selected vault id, or `all`. */
  value: string;
  onChange: (id: string) => void;
  /** Bumped by the parent when the list may have changed. */
  onVaultsChanged: () => void;
}

/**
 * Brain's vault bar: pick one vault or all of them, add a vault by its path,
 * edit what a vault leaves out. The daemon checks every path it is given.
 */
export function VaultSwitcher({ value, onChange, onVaultsChanged }: Props): React.ReactElement {
  const [list, setList] = useState<VaultList | null>(null);
  const [panel, setPanel] = useState<'closed' | 'add' | 'edit'>('closed');
  const [name, setName] = useState('');
  const [path, setPath] = useState('');
  const [excludeText, setExcludeText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    setList(await fetchVaults());
  }, []);
  useEffect(() => { void reload(); }, [reload]);

  const vaults = list?.vaults ?? [];
  // Nothing chosen yet = the first vault, as before several vaults existed.
  const selected = value || vaults[0]?.id || '';
  const current = vaults.find((v) => v.id === selected);

  const request = async (method: string, url: string, body?: unknown): Promise<VaultSummary[] | null> => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(url, {
        method,
        cache: 'no-store',
        headers: body === undefined ? undefined : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (!res.ok) {
        setError(await responseErrorMessage(res, t('vault.vaultsFailed')));
        return null;
      }
      const json = (await res.json()) as { vaults?: VaultSummary[] };
      await reload();
      onVaultsChanged();
      return json.vaults ?? [];
    } catch {
      setError(t('vault.vaultsFailed'));
      return null;
    } finally {
      setBusy(false);
    }
  };

  const add = async () => {
    const before = new Set(vaults.map((v) => v.id));
    const after = await request('POST', '/api/ui/vault/vaults', {
      path: path.trim(),
      ...(name.trim() ? { name: name.trim() } : {}),
      ...(excludeText.trim() ? { exclude: parseExclude(excludeText) } : {}),
    });
    if (!after) return;
    const created = after.find((v) => !before.has(v.id));
    if (created) onChange(created.id);
    setPanel('closed');
    setName(''); setPath(''); setExcludeText('');
  };

  const saveExclude = async () => {
    if (!current) return;
    const after = await request('PUT', `/api/ui/vault/vaults/${encodeURIComponent(current.id)}/exclude`, { exclude: parseExclude(excludeText) });
    if (after) setPanel('closed');
  };

  const remove = async () => {
    if (!current) return;
    if (!(await confirmAction({ title: t('vault.removeConfirm', { name: current.name }), confirmLabel: t('confirmDialog.delete'), destructive: true }))) return;
    const after = await request('DELETE', `/api/ui/vault/vaults/${encodeURIComponent(current.id)}`);
    if (after) { onChange(vaults.length > 2 ? ALL_VAULTS : (after[0]?.id ?? '')); setPanel('closed'); }
  };

  const openEdit = () => {
    setExcludeText((current?.exclude ?? list?.defaultExclude ?? []).join('\n'));
    setError(null);
    setPanel(panel === 'edit' ? 'closed' : 'edit');
  };

  return (
    <div className="flex shrink-0 flex-col gap-2 bg-muted/40 px-3 py-2 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        {vaults.length > 0 && (
          <select
            aria-label={t('vault.selectVault')}
            className="h-8 rounded-md bg-background px-2 text-xs [@media_(pointer:coarse)]:text-[16px]"
            value={selected}
            onChange={(e) => onChange(e.target.value)}
          >
            {vaults.length > 1 && <option value={ALL_VAULTS}>{t('vault.allVaults')}</option>}
            {vaults.map((v) => (
              <option key={v.id} value={v.id}>{v.reachable ? v.name : t('vault.unreachable', { name: v.name })}</option>
            ))}
          </select>
        )}
        <Button size="sm" variant="ghost" onClick={() => { setError(null); setPanel(panel === 'add' ? 'closed' : 'add'); }}>
          {t('vault.addVault')}
        </Button>
        {current && (
          <>
            <Button size="sm" variant="ghost" onClick={openEdit}>{t('vault.exclusions')}</Button>
            <Button size="sm" variant="ghost" onClick={() => void remove()} disabled={busy}>{t('vault.removeVault')}</Button>
            <span className="truncate text-muted-foreground">{current.path}</span>
          </>
        )}
        {vaults.length === 0 && <span className="text-muted-foreground">{t('vault.noVault')}</span>}
      </div>

      {panel === 'add' && (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap gap-2">
            <Input className="h-8 w-64 text-xs" value={path} onChange={(e) => setPath(e.target.value)}
              placeholder={t('vault.pathPlaceholder')} aria-label={t('vault.pathLabel')} />
            <Input className="h-8 w-44 text-xs" value={name} onChange={(e) => setName(e.target.value)}
              placeholder={t('vault.namePlaceholder')} aria-label={t('vault.nameLabel')} />
          </div>
          <textarea className="min-h-16 rounded-md bg-field-page p-2 text-xs [@media_(pointer:coarse)]:text-[16px]" value={excludeText}
            onChange={(e) => setExcludeText(e.target.value)} aria-label={t('vault.exclusions')}
            placeholder={t('vault.excludePlaceholder', { folders: (list?.defaultExclude ?? []).join(', ') })} />
          <div className="flex gap-2">
            <Button size="sm" onClick={() => void add()} disabled={busy || !path.trim()}>{t('vault.add')}</Button>
            <Button size="sm" variant="ghost" onClick={() => setPanel('closed')}>{t('vault.cancel')}</Button>
          </div>
        </div>
      )}

      {panel === 'edit' && current && (
        <div className="flex flex-col gap-2">
          <p className="text-muted-foreground">{t('vault.excludeHint')}</p>
          <textarea className="min-h-20 rounded-md bg-field-page p-2 text-xs [@media_(pointer:coarse)]:text-[16px]" value={excludeText}
            onChange={(e) => setExcludeText(e.target.value)} aria-label={t('vault.exclusions')} />
          <div className="flex gap-2">
            <Button size="sm" onClick={() => void saveExclude()} disabled={busy}>{t('vault.save')}</Button>
            <Button size="sm" variant="ghost" onClick={() => setPanel('closed')}>{t('vault.cancel')}</Button>
          </div>
        </div>
      )}

      {error && <p role="alert" className="text-destructive">{error}</p>}
    </div>
  );
}
