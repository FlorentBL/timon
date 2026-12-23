'use client';

/**
 * What the plugin can do, in plain words, the sensitive permissions first and
 * the hosts it contacts named. For an installed plugin and a superadmin, the
 * rights under them: where each stands and the gesture that allows or
 * withdraws it.
 */
import type { ReactElement } from 'react';
import { ShieldAlert, ShieldCheck } from 'lucide-react';
import { PluginRightsSection } from '@/components/plugin-permissions/rights-section';
import { formatList } from '@/lib/intl';
import { t } from '@/lib/i18n';
import { plainPermissionLines, type PermissionLine } from '@/lib/plugin-permissions';
import type { PluginView } from '@/lib/plugin-view';
import { cn } from '@/lib/utils';
import type { PageModel } from './model';

/** The ids that have rights of their own: a module of the product has none. */
const RIGHTS_ID = /^[a-z0-9-]{3,40}$/;

const words = (line: PermissionLine): string => (line.key ? t(line.key) : line.permissions.join(', '));

export function PermissionRows({ permissions, sensitive, hosts }: {
  permissions: readonly string[];
  sensitive: readonly string[];
  hosts: readonly string[];
}): ReactElement {
  return (
    <ul className="m-0 flex list-none flex-col gap-1 p-0" data-testid="page-permission-rows">
      {plainPermissionLines(permissions, sensitive).map((line) => {
        const Icon = line.sensitive ? ShieldAlert : ShieldCheck;
        return (
          <li
            key={line.permissions.join(' ')}
            title={line.permissions.join(', ')}
            data-sensitive={line.sensitive ? 'true' : undefined}
            className={cn('flex gap-3 rounded-xl px-3 py-2.5', line.sensitive ? 'bg-amber-500/10' : 'bg-card')}
          >
            <Icon className={cn('mt-0.5 h-4 w-4 shrink-0', line.sensitive ? 'text-warning' : 'text-muted-foreground')} aria-hidden />
            <div className="min-w-0 text-[13.5px]">
              <p className="m-0 font-medium">
                {words(line)}
                {line.sensitive && <span className="ml-2 text-[12px] text-warning">{t('pluginsPage.catalog.sensitive')}</span>}
              </p>
              {hosts.length > 0 && line.permissions.includes('http:outbound') && (
                <p className="m-0 mt-0.5 break-words text-[12.5px] text-muted-foreground" data-testid="page-hosts">
                  {t('pluginsPlugin.permissions.contacts', { hosts: formatList([...hosts]) })}
                </p>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

export function PermissionsTab({ model, view }: { model: PageModel; view: PluginView | null }): ReactElement {
  return (
    <div className="flex flex-col gap-4" data-testid="page-tab-permissions">
      {model.update && model.addedPermissions.length > 0 && (
        <section className="flex flex-col gap-2 rounded-2xl bg-amber-500/10 p-3" data-testid="page-added-permissions">
          <h2 className="m-0 text-[13.5px] font-semibold">{t('pluginsPlugin.permissions.added', { version: model.update.version })}</h2>
          <PermissionRows permissions={model.addedPermissions} sensitive={[]} hosts={[]} />
        </section>
      )}
      {model.permissions.length === 0
        ? <p className="m-0 rounded-xl bg-card px-4 py-3 text-[13.5px] text-muted-foreground">{t('pluginsPage.catalog.permissionsNone')}</p>
        : (
          <>
            <PermissionRows permissions={model.permissions} sensitive={model.sensitive} hosts={model.hosts} />
            <p className="m-0 max-w-[62ch] text-[13px] text-muted-foreground">{t('pluginsPlugin.permissions.consent')}</p>
          </>
        )}
      {view?.installed && view.card.enabled !== null && RIGHTS_ID.test(view.id) && <PluginRightsSection plugin={view.card} />}
    </div>
  );
}
