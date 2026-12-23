'use client';

/**
 * A Pro plugin as Timon itself presents it: its card on the Timon Pro page, and
 * its page while neither the catalog nor this machine has it. Nothing here
 * depends on the catalog answering.
 */
import { useEffect, useState, type ReactElement, type ReactNode } from 'react';
import Link from 'next/link';
import { Check } from 'lucide-react';
import { CatalogPermissionLines } from '@/components/plugin-install-catalog';
import { Button } from '@/components/ui/button';
import { t } from '@/lib/i18n';
import { catalogMediaProxyUrl, fetchCatalogPlugin, type CatalogPluginAnswer } from '@/lib/marketplace';
import { SHIPPED_PRO, shippedWords, type ProStanding } from '@/lib/plugin-pro';
import type { PluginView } from '@/lib/plugin-view';
import { pluginHref } from '@/lib/plugins-routes';
import { AreaBackButton } from './area-nav';
import { PluginCover } from './cover';
import { HeadingBar, TileOnCover } from './cover-heading';
import { PluginTile } from './pieces';
import { pluginCoverSource, type PluginFace } from './plugin-banner';
import { ProComingSoon, ProGate, ProUpgradeActions } from './pro-actions';
import { ProBadge } from './pro-badge';
import { Screen } from './screen-parts';
import { InstallAction, tileOf } from './view-row';

export function proName(id: string, view: PluginView | null): string {
  return shippedWords(id)?.name ?? view?.name ?? id;
}

function description(id: string, view: PluginView | null): string | null {
  return shippedWords(id)?.description ?? view?.description ?? null;
}

/** What the offer paints the banner from: what the plugin's own page does. */
export function proFace(id: string, view: PluginView | null, page: CatalogPluginAnswer | null): PluginFace {
  return {
    id,
    name: proName(id, view),
    category: view?.category ?? 'agents',
    brand: view?.brand ?? null,
    iconUrl: view?.iconUrl ?? null,
    imageUrl: catalogMediaProxyUrl(view?.entry?.icon ?? null),
    coverUrl: view?.card.coverUrl ?? catalogMediaProxyUrl(page?.media.cover ?? null),
    palette: view?.installed?.palette ?? page?.page.palette ?? null,
    bundled: false,
  };
}

/** The listing names no cover and no palette: only the plugin's catalog page does. */
function useCatalogPage(id: string, listed: boolean): CatalogPluginAnswer | null {
  const [answer, setAnswer] = useState<CatalogPluginAnswer | null>(null);
  useEffect(() => {
    if (!listed) return undefined;
    let live = true;
    // An unreadable page leaves the banner to what the listing says.
    void fetchCatalogPlugin(id).then((next) => { if (live) setAnswer(next); }).catch(() => {});
    return () => { live = false; };
  }, [id, listed]);
  return answer;
}

function tile(id: string, view: PluginView | null, size: 'md' | 'lg') {
  return view ? tileOf(view, size) : { id, name: proName(id, null), category: 'agents' as const, brand: null, iconUrl: null, imageUrl: null, size };
}

export function ProBenefits({ id }: { id: string }): ReactElement | null {
  const benefits = SHIPPED_PRO[id]?.benefits ?? [];
  if (benefits.length === 0) return null;
  return (
    <ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-[14px]" data-testid="pro-benefits">
      {benefits.map((benefit) => (
        <li key={benefit} className="flex items-start gap-2.5">
          <Check className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
          <span>{t(`pluginsPro.plugins.${id}.benefits.${benefit}`)}</span>
        </li>
      ))}
    </ul>
  );
}

/** Where a licence holder stands with this plugin: installed, installable, or not in the catalog yet. */
function Holder({ view, size }: { view: PluginView | null; size: 'md' | 'lg' }): ReactNode {
  if (!view) return <ProComingSoon />;
  return <InstallAction view={view} size={size} />;
}

export function ProPluginCard({ id, view, standing }: { id: string; view: PluginView | null; standing: ProStanding }): ReactElement {
  const page = useCatalogPage(id, Boolean(view?.entry));
  return (
    <article className="overflow-hidden rounded-[26px] bg-card pb-6" data-testid="pro-plugin" data-plugin-id={id}>
      <PluginCover source={pluginCoverSource(proFace(id, view, page))} />
      <div className="flex flex-col gap-3.5 px-6 pt-5 max-[680px]:px-4">
        <h3 className="m-0 flex flex-wrap items-center gap-2.5 text-[20px] font-semibold -tracking-[0.01em]">
          {proName(id, view)}
          <ProBadge />
        </h3>
        {description(id, view) && <p className="m-0 max-w-[62ch] text-[14.5px]">{description(id, view)}</p>}
        <ProBenefits id={id} />
        <div className="flex flex-wrap items-center gap-2.5 pt-1">
          <Button asChild size="lg" variant="secondary">
            <Link href={pluginHref(id)}>{t('pluginsPro.details')}</Link>
          </Button>
          {standing.licensed && <Holder view={view} size="lg" />}
        </div>
      </div>
    </article>
  );
}

export function ShippedProPage({ id, standing }: { id: string; standing: ProStanding }): ReactElement {
  const shipped = SHIPPED_PRO[id]!;
  return (
    <Screen testId="plugins-plugin" className="max-w-[1080px]">
      <AreaBackButton />
      <div className="mt-4 flex flex-col gap-5">
        <div>
          <PluginCover source={pluginCoverSource(proFace(id, null, null))} />
          <HeadingBar>
            <TileOnCover>
              <PluginTile value={tile(id, null, 'lg')} />
            </TileOnCover>
            <div className="min-w-0 flex-1 basis-[200px] pt-11">
              <h1 className="m-0 flex flex-wrap items-center gap-3 text-[30px] font-semibold leading-tight -tracking-[0.018em] max-[680px]:text-[24px]">
                {proName(id, null)}
                <ProBadge />
              </h1>
              <p className="m-0 mt-1.5 text-[13.5px] text-muted-foreground">{t('pluginsPage.catalog.publisher', { publisher: 'Timon' })}</p>
            </div>
            <div className="pt-11 max-[680px]:w-full max-[680px]:pt-0">
              {standing.licensed === false && <ProUpgradeActions standing={standing} />}
              {standing.licensed === true && <ProComingSoon />}
            </div>
          </HeadingBar>
        </div>
        <p className="m-0 max-w-[62ch] text-[16.5px] leading-normal">{description(id, null)}</p>
        <ProGate standing={standing} refused={false} />
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_300px]">
          <div className="flex min-w-0 flex-col gap-6">
            <section className="flex flex-col gap-3">
              <h2 className="m-0 text-[16px] font-semibold">{t('pluginsPro.adds')}</h2>
              <ProBenefits id={id} />
            </section>
            <section className="flex flex-col gap-1.5">
              <h2 className="m-0 text-[16px] font-semibold">{t('pluginsPro.ends.title')}</h2>
              <p className="m-0 max-w-[62ch] text-[14px] text-muted-foreground">{t('pluginsPro.ends.text')}</p>
            </section>
          </div>
          <section className="flex flex-col gap-2" data-testid="page-permissions">
            <h2 className="m-0 text-[12px] font-medium text-muted-foreground">{t('pluginsPlugin.permissions.summary')}</h2>
            <div className="rounded-xl bg-card px-4 py-3">
              <CatalogPermissionLines permissions={shipped.permissions} sensitive={shipped.sensitive} />
            </div>
          </section>
        </div>
      </div>
    </Screen>
  );
}
