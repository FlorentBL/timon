'use client';

/**
 * "Elsewhere in Timon": what Timon keeps sealed outside the Secrets list
 * (plugin settings, MCP servers, triggers, machines, browser passwords), one
 * line per owner, with the screen that manages it. Read-only: the daemon
 * answers counts and labels (`GET /api/secrets/holders`), never a value.
 *
 * Self-contained on purpose: the Secrets page only mounts `ElsewhereLink`.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { confirmAction } from '@/components/confirm-dialog/confirm-dialog-context';
import { apiErrorMessage } from '@/lib/api-error';
import { t } from '@/lib/i18n';
import { elsewhereTotal, ownerRows, type Holder, type SourceFile } from '@/lib/secrets-elsewhere';

type Inventory = { holders: Holder[]; sourceFile: SourceFile };

async function readError(res: Response): Promise<string> {
  const json = await res.json().catch(() => null);
  return apiErrorMessage(json, { status: res.status });
}

export function ElsewhereLink(): React.ReactElement | null {
  const [inventory, setInventory] = useState<Inventory | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/ui/secrets/holders', { cache: 'no-store' });
      if (!res.ok) return;
      setInventory((await res.json()) as Inventory);
    } catch { /* the line is a convenience: no inventory, no line */ }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const rows = useMemo(() => (inventory ? ownerRows(inventory.holders) : []), [inventory]);
  const total = elsewhereTotal(rows);
  const file = inventory?.sourceFile;
  if (!inventory || (!file?.exists && rows.length === 0)) return null;

  async function deleteFile(): Promise<void> {
    if (!(await confirmAction({ title: t('secretsElsewhere.file.confirm'), confirmLabel: t('secretsElsewhere.file.delete'), destructive: true }))) return;
    setBusy(true);
    try {
      const res = await fetch('/api/ui/secrets/source-file', { method: 'DELETE' });
      if (!res.ok) throw new Error(await readError(res));
      toast.success(t('secretsElsewhere.file.deleted'));
      await load();
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function rotate(): Promise<void> {
    if (!(await confirmAction({ title: t('secretsElsewhere.rotate.confirm'), confirmLabel: t('secretsElsewhere.rotate.action') }))) return;
    setBusy(true);
    try {
      const res = await fetch('/api/ui/secrets/rekey', { method: 'POST' });
      if (!res.ok) throw new Error(await readError(res));
      const body = (await res.json().catch(() => ({}))) as { rotated?: number };
      toast.success(t('secretsElsewhere.rotate.done', { count: body.rotated ?? 0 }));
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-4 text-[13px]">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="self-start text-left text-muted-foreground hover:text-foreground"
      >
        {total > 0 ? t('secretsElsewhere.link', { count: total }) : t('secretsElsewhere.title')} {open ? '⌃' : '›'}
      </button>

      {open ? (
        <div className="flex max-w-xl flex-col gap-5">
          <h2 className="m-0 text-[15px] font-semibold">{t('secretsElsewhere.title')}</h2>
          <p className="m-0 text-muted-foreground">{t('secretsElsewhere.intro')}</p>

          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {rows.map((row) => (
              <li key={row.owner} className="flex items-baseline gap-3">
                <span className="min-w-0 flex-1">
                  {t(`secretsElsewhere.owner.${row.owner}`)}
                  {row.outsideRotation ? (
                    <span className="ml-2 text-[12px] text-muted-foreground">{t('secretsElsewhere.outsideRotation')}</span>
                  ) : null}
                </span>
                <span className="tabular-nums text-muted-foreground">
                  {row.count > 0 ? row.count : t('secretsElsewhere.notCounted')}
                </span>
                {row.manage ? (
                  <Link prefetch={false} href={row.manage} className="text-foreground underline underline-offset-2">
                    {t('secretsElsewhere.manage')}
                  </Link>
                ) : (
                  <span className="invisible">{t('secretsElsewhere.manage')}</span>
                )}
              </li>
            ))}
          </ul>

          {file?.exists ? (
            <div className="flex flex-col gap-2">
              <p className="m-0 font-medium text-primary">{t('secretsElsewhere.file.title')}</p>
              <p className="m-0 text-muted-foreground">{t('secretsElsewhere.file.body', { count: file.keys.length })}</p>
              {file.missing.length > 0 ? (
                <p className="m-0 text-muted-foreground">
                  {t('secretsElsewhere.file.missing', { names: file.missing.join(', ') })}
                </p>
              ) : null}
              <div>
                <Button size="sm" variant="outline" disabled={busy || file.missing.length > 0} onClick={() => void deleteFile()}>
                  {t('secretsElsewhere.file.delete')}
                </Button>
              </div>
            </div>
          ) : null}

          <div className="flex flex-col gap-2">
            <p className="m-0 text-muted-foreground">{t('secretsElsewhere.rotate.hint')}</p>
            <div>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => void rotate()}>
                {t('secretsElsewhere.rotate.action')}
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
