'use client';

/**
 * The versions of a plugin with their notes, the installed one marked, and the
 * way back to the one this machine kept.
 */
import type { ReactElement, ReactNode } from 'react';
import { t } from '@/lib/i18n';
import { formatDate } from '@/lib/intl';
import type { CatalogVersion } from '@/lib/marketplace';

function Tag({ children }: { children: ReactNode }): ReactElement {
  return <span className="rounded-md bg-foreground/[0.06] px-2 py-0.5 text-[11.5px] font-medium text-muted-foreground">{children}</span>;
}

export function VersionsTab({ versions, installedVersion, rollback, canRevert, reverting, onRevert }: {
  versions: readonly CatalogVersion[];
  installedVersion: string | null;
  /** The previous version this machine kept. */
  rollback: string | null;
  canRevert: boolean;
  reverting: boolean;
  onRevert: () => void;
}): ReactElement {
  const listed = versions.some((version) => version.version === installedVersion);
  const rows: Array<Pick<CatalogVersion, 'version'> & Partial<CatalogVersion>> = installedVersion && !listed
    ? [{ version: installedVersion }, ...versions]
    : [...versions];
  const revert = rollback && canRevert && (
    <button
      type="button"
      className="ml-auto text-[13px] text-primary underline-offset-4 hover:underline disabled:opacity-50"
      disabled={reverting}
      onClick={onRevert}
    >
      {t('pluginsPage.discover.revert', { version: rollback })}
    </button>
  );
  const kept = rows.some((row) => row.version === rollback);

  return (
    <div className="flex flex-col gap-1" data-testid="page-tab-versions">
      {rollback && canRevert && !kept && (
        <p className="m-0 flex flex-wrap items-center gap-2 rounded-xl bg-card px-4 py-3 text-[13px] text-muted-foreground" data-testid="page-rollback">
          {t('pluginsPage.discover.previousKept', { version: rollback })}
          {revert}
        </p>
      )}
      {rows.map((row) => (
        <article key={row.version} className="rounded-xl bg-card px-4 py-3" data-version={row.version}>
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="m-0 text-[14px] font-semibold tabular-nums">{row.version}</h2>
            {row.publishedAt && <span className="text-[12.5px] tabular-nums text-muted-foreground">{formatDate(row.publishedAt)}</span>}
            {row.version === installedVersion && <Tag>{t('pluginsPage.discover.installedLabel')}</Tag>}
            {row.yanked && <Tag>{t('pluginsPage.discover.withdrawn')}</Tag>}
            {row.version === rollback && revert}
          </div>
          {row.releaseNotes && (
            <p className="m-0 mt-1.5 max-w-[64ch] whitespace-pre-line break-words text-[13.5px] text-muted-foreground">{row.releaseNotes}</p>
          )}
        </article>
      ))}
    </div>
  );
}
