'use client';

/**
 * The call to Timon Pro: the product's occupant of `plugins.pro`, and the host
 * that paints whoever holds that slot.
 */
import type { CSSProperties, ReactElement } from 'react';
import Link from 'next/link';
import { Check, ExternalLink, Lock } from 'lucide-react';
import { t } from '@/lib/i18n';
import { PLUGINS_PRO_SLOT } from '@/lib/plugin-host/slots';
import { LICENCE_HREF, PRICING_URL, type ProStanding } from '@/lib/plugin-pro';
import { PLUGINS_PRO } from '@/lib/plugins-routes';
import { reportUsage, usageSurface } from '@/lib/usage-events';
import { cn } from '@/lib/utils';
import { Piece } from './pieces';
import { PluginProProvider, usePluginPro, type PluginProAction, type PluginProValue } from './pro-context';

/** The actions asked for, in that order; `activate` only for who may enter a key. */
export function proActions(ids: ReadonlyArray<PluginProAction['id']>, standing: Pick<ProStanding, 'canActivate'>): PluginProAction[] {
  return ids.filter((id) => id !== 'activate' || standing.canActivate).map((id) => ({
    id,
    label: t(`pluginsPro.actions.${id}`),
    href: id === 'plans' ? PRICING_URL : id === 'activate' ? LICENCE_HREF : PLUGINS_PRO,
    external: id === 'plans',
    select: () => {
      if (id === 'plans') reportUsage({ name: 'upgrade_action', surface: usageSurface(), action: 'buy_opened', entryPoint: 'other' });
    },
  }));
}

function ActionLink({ action, className }: { action: PluginProAction; className: string }): ReactElement {
  if (action.external) {
    return (
      <a href={action.href} target="_blank" rel="noopener noreferrer" onClick={action.select} data-pro-action={action.id} className={className}>
        {action.label}
        <ExternalLink className="size-3.5" aria-hidden />
      </a>
    );
  }
  return (
    <Link href={action.href} onClick={action.select} data-pro-action={action.id} className={className}>
      {action.label}
    </Link>
  );
}

/** Its own colours in both themes, as a cover has: the offer reads the same everywhere. */
const PRO_SURFACE: CSSProperties = {
  backgroundImage: 'radial-gradient(700px 420px at 92% 0, oklch(0.74 0.15 62 / 0.9), transparent 65%), linear-gradient(135deg, oklch(0.36 0.09 25), oklch(0.52 0.14 38))',
};
const PILL = 'inline-flex h-10 items-center gap-2 whitespace-nowrap rounded-xl px-4 text-[14px] font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white';
const SOLID = cn(PILL, 'bg-white text-[oklch(0.36_0.1_30)] hover:bg-white/90');
const GHOST = cn(PILL, 'bg-white/15 text-white hover:bg-white/25');

export function ProductPluginPro(): ReactElement | null {
  const value = usePluginPro();
  if (!value) return null;
  const { variant, title, text, status, actions } = value;
  if (variant === 'gate') {
    return (
      <section className="flex flex-wrap items-center gap-4 rounded-[20px] bg-primary/10 px-5 py-4" data-testid="pro-gate">
        <Lock className="size-6 shrink-0 text-primary" aria-hidden />
        <div className="min-w-0 flex-1 basis-[280px]">
          <h2 className="m-0 text-[15px] font-semibold">{title}</h2>
          <p className="m-0 mt-0.5 text-[13.5px] text-muted-foreground">{text}</p>
        </div>
        {actions.map((action) => (
          <ActionLink key={action.id} action={action} className="inline-flex items-center gap-1 text-[13.5px] text-primary underline-offset-4 hover:underline" />
        ))}
      </section>
    );
  }
  const hero = variant === 'hero';
  return (
    <section
      className={cn('text-white', hero ? 'rounded-[28px] px-10 py-9 max-[680px]:px-5 max-[680px]:py-6' : 'flex flex-wrap items-center gap-x-5 gap-y-3 rounded-3xl px-6 py-5')}
      style={PRO_SURFACE}
      data-testid={`pro-${variant}`}
    >
      <div className={cn('min-w-0', !hero && 'flex-1 basis-[280px]')}>
        {hero
          ? <h1 className="m-0 max-w-[15ch] text-balance text-[38px] font-semibold leading-[1.08] -tracking-[0.03em] max-[680px]:text-[28px]">{title}</h1>
          : <h2 className="m-0 text-[20px] font-semibold -tracking-[0.01em]">{title}</h2>}
        <p className={cn('m-0 text-white/90', hero ? 'mt-3 max-w-[50ch] text-[16px]' : 'mt-1 max-w-[60ch] text-[14px]')}>{text}</p>
      </div>
      {(status || actions.length > 0) && (
        <div className={cn('flex flex-wrap items-center gap-2.5', hero ? 'mt-6' : 'ml-auto')}>
          {status && (
            <span className={GHOST} data-testid="pro-status">
              <Check className="size-4" aria-hidden />
              {status}
            </span>
          )}
          {actions.map((action, index) => <ActionLink key={action.id} action={action} className={index === 0 ? SOLID : GHOST} />)}
        </div>
      )}
    </section>
  );
}

export function ProBanner({ value }: { value: PluginProValue }): ReactElement {
  return (
    <PluginProProvider value={value}>
      <Piece slot={PLUGINS_PRO_SLOT} Product={ProductPluginPro} />
    </PluginProProvider>
  );
}
