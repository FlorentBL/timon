'use client';

/**
 * What the consent sheet adds for a plugin of the catalog (CDC F-INST-2,
 * F-INST-4): who publishes it and how far Timon vouches for them (Official,
 * Verified, Community), the checks the daemon ran on this machine before the
 * sheet opened, the permissions in plain words, and, for a bundle, the
 * plugins it brings from the catalog, installed with it on the same click.
 *
 * Everything here is read from the daemon's answer, which read it from the
 * SIGNED index: no page of the site, no price (the catalog is free).
 */
import { BadgeCheck, Check, Info, ShieldCheck, Users } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { catalogRequirementText, type CatalogCheck, type CatalogChild, type CatalogFacts, type CatalogTrust } from '@/lib/plugin-install';
import { plainPermissionLines } from '@/lib/plugin-permissions';
import { t } from '@/lib/i18n';
import { cn } from '@/lib/utils';

const TRUST_ICON = { official: BadgeCheck, verified: ShieldCheck, community: Users } as const;
const TRUST_TONE: Record<CatalogTrust, string> = {
  official: 'border-sky-500/40 bg-sky-500/10 text-sky-800 dark:text-sky-300',
  verified: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300',
  community: 'border-border bg-muted/60 text-muted-foreground',
};

/** `plain`: a few coloured words beside a name, as the rows of the Plugins area read it. */
const TRUST_TEXT: Record<CatalogTrust, string> = { official: 'text-primary', verified: 'text-success', community: 'text-muted-foreground' };

export function CatalogTrustBadge({ trust, plain = false }: { trust: CatalogTrust; plain?: boolean }): React.ReactElement {
  const Icon = TRUST_ICON[trust];
  if (plain) {
    return (
      <span className={cn('inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-xs font-medium', TRUST_TEXT[trust])} data-trust={trust}>
        <Icon className="h-3 w-3" aria-hidden />
        {t(`pluginsPage.catalog.trust.${trust}`)}
      </span>
    );
  }
  return (
    <Badge variant="outline" className={cn('gap-1 border font-medium shadow-none', TRUST_TONE[trust])} data-trust={trust}>
      <Icon className="h-3 w-3" aria-hidden />
      {t(`pluginsPage.catalog.trust.${trust}`)}
    </Badge>
  );
}

function checkText(check: CatalogCheck): string {
  switch (check.check) {
    case 'index-signed': return t('pluginsPage.catalog.checks.indexSigned');
    case 'archive-digest': return t('pluginsPage.catalog.checks.archiveDigest');
    case 'package-signature': return t('pluginsPage.catalog.checks.packageSignature', { keyId: check.keyId });
    case 'publisher-signature': return t('pluginsPage.catalog.checks.publisherSignature');
    case 'not-revoked': return t('pluginsPage.catalog.checks.notRevoked');
    case 'compatible': return t('pluginsPage.catalog.checks.compatible', { node: check.node });
    case 'review': return t(check.reviewed ? 'pluginsPage.catalog.checks.reviewed' : 'pluginsPage.catalog.checks.automated');
  }
}

export function CatalogPermissionLines({ permissions, sensitive }: { permissions: readonly string[]; sensitive: readonly string[] }): React.ReactElement {
  const lines = plainPermissionLines(permissions, sensitive);
  if (lines.length === 0) return <p className="m-0 text-[12px] text-muted-foreground">{t('pluginsPage.catalog.permissionsNone')}</p>;
  return (
    <ul className="m-0 list-none space-y-1 p-0 text-[12px] leading-relaxed" data-testid="catalog-permissions">
      {lines.map((line) => (
        <li
          key={line.permissions.join(' ')}
          title={line.permissions.join(', ')}
          className={line.sensitive ? 'text-amber-900 dark:text-amber-200' : 'text-muted-foreground'}
          data-sensitive={line.sensitive ? 'true' : undefined}
        >
          {line.key ? t(line.key) : line.permissions.join(', ')}
          {line.sensitive && <span className="ml-1.5 font-medium">{t('pluginsPage.catalog.sensitive')}</span>}
        </li>
      ))}
    </ul>
  );
}

/** Who publishes it and how far Timon vouches for them: an install and an update say it the same way. */
export function CatalogPublisher({ publisher, trust, beta = false }: { publisher: string; trust: CatalogTrust; beta?: boolean }): React.ReactElement {
  return (
    <div className="space-y-1.5 rounded-md bg-muted/40 px-3 py-2.5" data-testid="catalog-publisher">
      <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
        <span className="font-medium">{t('pluginsPage.catalog.publisher', { publisher })}</span>
        <CatalogTrustBadge trust={trust} />
        {beta && <Badge variant="outline" className="font-medium shadow-none">{t('pluginsPage.catalog.beta')}</Badge>}
      </div>
      <p className="m-0 text-[12px] leading-relaxed text-muted-foreground">{t(`pluginsPage.catalog.trustHint.${trust}`)}</p>
    </div>
  );
}

export function PluginInstallCatalog({ catalog, bundled }: { catalog: CatalogFacts; bundled: readonly CatalogChild[] }): React.ReactElement {
  return (
    <div className="space-y-4" data-testid="catalog-consent">
      <CatalogPublisher publisher={catalog.publisher} trust={catalog.trust} beta={catalog.channel === 'beta'} />

      <div className="space-y-1.5">
        <p className="m-0 text-[12px] font-medium">{t('pluginsPage.catalog.checksTitle')}</p>
        <ul className="m-0 list-none space-y-1 p-0 text-[12px] leading-relaxed text-muted-foreground" data-testid="catalog-checks">
          {catalog.checks.map((check) => {
            const passed = check.check !== 'review' || check.reviewed;
            const Icon = passed ? Check : Info;
            return (
              <li key={check.check} className="flex gap-1.5" data-check={check.check}>
                <Icon className={cn('mt-0.5 h-3.5 w-3.5 shrink-0', passed ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400')} aria-hidden />
                <span>{checkText(check)}</span>
              </li>
            );
          })}
        </ul>
      </div>

      <div className="space-y-1.5">
        <p className="m-0 text-[12px] font-medium">{t('pluginsPage.catalog.permissionsTitle')}</p>
        <CatalogPermissionLines permissions={catalog.permissions} sensitive={catalog.sensitive} />
      </div>

      {bundled.length > 0 && (
        <div className="space-y-1.5" data-testid="catalog-children">
          <p className="m-0 text-[12px] font-medium">{t('pluginsPage.catalog.childrenTitle')}</p>
          <ul className="m-0 list-none space-y-2 p-0 text-[12px]">
            {bundled.map((child) => (
              <li key={child.id} className="space-y-1 rounded-md bg-muted/30 px-3 py-2" data-child={child.id} data-state={child.state}>
                {child.state === 'staged'
                  ? (
                    <>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-medium">{child.preview.label ?? child.id}</span>
                        <span className="tabular-nums text-muted-foreground">{child.catalog.version}</span>
                        <CatalogTrustBadge trust={child.catalog.trust} />
                      </div>
                      <CatalogPermissionLines permissions={child.catalog.permissions} sensitive={child.catalog.sensitive} />
                      <p className="m-0 text-muted-foreground">{t('pluginsPage.catalog.childGrantsLater')}</p>
                    </>
                  )
                  : (
                    <>
                      <span className="font-medium">{child.id}</span>
                      <p className={cn('m-0', child.state === 'refused' ? 'text-destructive' : 'text-muted-foreground')}>
                        {child.state === 'absent'
                          ? t('pluginsPage.catalog.childAbsent')
                          : child.requires
                            ? catalogRequirementText(child.requires)
                            : t(`pluginsPage.catalog.childRefused.${child.code === 'revoked' ? 'revoked' : 'other'}`)}
                      </p>
                    </>
                  )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
