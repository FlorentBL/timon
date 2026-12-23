'use client';

/**
 * The Timon Pro offer: what it promises, its plugins, what Free and Pro each
 * give, and what happens when a licence ends. Shipped with Timon: the page is
 * whole with no catalog, and names no price.
 */
import type { ReactElement } from 'react';
import { t } from '@/lib/i18n';
import { SHIPPED_PRO_PLUGINS } from '@/lib/plugin-pro';
import { directoryViews } from '@/lib/plugin-view';
import { cn } from '@/lib/utils';
import { usePluginsArea } from '../area-data';
import { proActions, ProBanner } from '../pro-banner';
import { useProStanding } from '../pro-actions';
import { ProPluginCard } from '../pro-plugin';
import { AreaNotices, Screen } from '../screen-parts';

/** `[row, what Free gives, what Pro gives]`; a `null` is "not there". */
const ROWS = [
  ['agents', 'included', 'included'],
  ['plugins', 'included', 'included'],
  ['accounts', 'justYou', 'several'],
  ['groups', null, 'included'],
  ['log', null, 'included'],
] as const;

function Comparison(): ReactElement {
  const cell = 'px-4 py-3 max-[560px]:px-2.5';
  const pro = cn(cell, 'bg-primary/10');
  return (
    <div role="table" aria-label={t('pluginsPro.compare.title')} className="grid grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_minmax(0,1fr)] rounded-[22px] bg-card p-2.5 text-[14px] max-[560px]:text-[12.5px]">
      <div role="row" className="contents">
        <span role="columnheader" className={cell} />
        <span role="columnheader" className={cn(cell, 'text-[15px] font-semibold')}>{t('pluginsPro.compare.free')}</span>
        <span role="columnheader" className={cn(pro, 'rounded-t-[13px] text-[15px] font-semibold')}>{t('pluginsPro.compare.pro')}</span>
      </div>
      {ROWS.map(([row, free, paid], index) => (
        <div key={row} role="row" className="contents">
          <span role="rowheader" className={cell}>{t(`pluginsPro.compare.rows.${row}`)}</span>
          <span role="cell" className={cn(cell, free === null && 'text-muted-foreground')}>{free === null ? '—' : t(`pluginsPro.compare.${free}`)}</span>
          <span role="cell" className={cn(pro, index === ROWS.length - 1 && 'rounded-b-[13px]')}>{t(`pluginsPro.compare.${paid}`)}</span>
        </div>
      ))}
    </div>
  );
}

export function ProScreen(): ReactElement {
  const { views } = usePluginsArea();
  const standing = useProStanding();
  const listed = directoryViews(views).filter((view) => view.pro);
  const ids = [...new Set([...SHIPPED_PRO_PLUGINS, ...listed.map((view) => view.id)])];

  return (
    <Screen testId="plugins-pro" className="max-w-[1080px]">
      <ProBanner
        value={{
          variant: 'hero',
          title: t('pluginsPro.hero.title'),
          text: t('pluginsPro.hero.text'),
          status: standing.licensed ? t('pluginsPro.active') : null,
          actions: standing.licensed === false ? proActions(['plans', 'activate'], standing) : [],
        }}
      />
      <AreaNotices />
      {standing.ended && (
        <p className="m-0 mt-4 rounded-2xl bg-amber-500/10 px-4 py-3 text-[13.5px] text-amber-700 dark:text-amber-400" role="status" data-testid="pro-ended">
          {t('pluginsPro.gate.ended')}
        </p>
      )}
      <section className="mt-9 flex flex-col gap-3">
        <h2 className="m-0 text-[18px] font-semibold">{t('pluginsPro.pluginsTitle')}</h2>
        {ids.map((id) => <ProPluginCard key={id} id={id} view={views.find((view) => view.id === id) ?? null} standing={standing} />)}
      </section>
      <section className="mt-9 flex flex-col gap-3">
        <h2 className="m-0 text-[18px] font-semibold">{t('pluginsPro.compare.title')}</h2>
        <Comparison />
      </section>
      <section className="mt-9 flex flex-col gap-1.5">
        <h2 className="m-0 text-[18px] font-semibold">{t('pluginsPro.ends.title')}</h2>
        <p className="m-0 max-w-[62ch] text-[14px] text-muted-foreground">{t('pluginsPro.ends.text')}</p>
      </section>
    </Screen>
  );
}
