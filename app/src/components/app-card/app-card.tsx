'use client';

/**
 * An app card of the Apps catalogue, and the host that paints it. The host
 * (`AppCardHost`) puts one app in context and paints the `apps.card` slot's
 * occupant — the product's card while no plugin took the slot, or when the
 * module that registers it is off. The product's card (`ProductAppCard`) is
 * that default occupant: it takes no props and reads `useAppCard()`.
 */

import type { ReactElement } from 'react';
import Link from 'next/link';
import { Check, Loader2, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useOptionalConnectorActions } from '@/components/plugins-area/connectors/actions-context';
import { SlotSingle, useSlotEntries } from '@/lib/plugin-host/render';
import { APP_CARD_SLOT } from '@/lib/plugin-host/slots';
import { t } from '@/lib/i18n';
import { connectorHref } from '@/lib/plugins-routes';
import { cn } from '@/lib/utils';
import { AppCardProvider, useAppCard, type AppCardApp, type AppCardValue } from './app-card-context';

export function AppCardHost({ value }: { value: AppCardValue }): ReactElement {
  const claimed = useSlotEntries(APP_CARD_SLOT).length > 0;
  return (
    <AppCardProvider value={value}>
      {claimed ? <SlotSingle name={APP_CARD_SLOT} /> : <ProductAppCard />}
    </AppCardProvider>
  );
}

/** Black or white text, whichever reads on the brand colour (WCAG relative luminance). */
export function monogramInk(hex: string): '#000000' | '#FFFFFF' {
  const channel = (i: number) => {
    const c = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2);
  return luminance > 0.4 ? '#000000' : '#FFFFFF';
}

/**
 * The brand tile of an app: the publisher's logo when the catalogue ships one,
 * its monogram otherwise. The logo is drawn from path data, never injected markup.
 */
export function AppIcon({ icon, size = 'md' }: { icon: AppCardApp['icon']; size?: 'xs' | 'md' | 'lg' }): ReactElement {
  const ink = monogramInk(icon.color);
  return (
    <span
      aria-hidden
      className={cn(
        // The ring keeps a white tile visible on a light card.
        'inline-flex shrink-0 items-center justify-center font-semibold tracking-tight ring-1 ring-inset ring-black/[0.06] dark:ring-white/10',
        size === 'lg' ? 'size-12 rounded-xl text-[17px]' : size === 'xs' ? 'size-4 rounded-[4px] text-[8px]' : 'size-11 rounded-[26%] text-[14px]',
      )}
      style={{ backgroundColor: icon.color, color: ink }}
    >
      {icon.logo ? (
        <svg viewBox={icon.logo.viewBox} className={size === 'lg' ? 'size-6' : size === 'xs' ? 'size-2.5' : 'size-5'} focusable="false">
          {icon.logo.paths.map((path, i) => <path key={i} d={path.d} fill={path.fill ?? ink} />)}
        </svg>
      ) : icon.monogram}
    </span>
  );
}

function CardState({ tone, children }: { tone?: 'warning'; children: string }): ReactElement {
  return <span className={cn('whitespace-nowrap text-[12.5px]', tone ? 'text-warning' : 'text-muted-foreground')}>{children}</span>;
}

function CardAction({ host }: { host: AppCardValue }): ReactElement {
  const actions = useOptionalConnectorActions();
  const { status } = host;
  const health = actions?.entry(host.app.mcpId)?.health;
  if (status === 'blocked') return <CardState>{t('apps.status.blocked')}</CardState>;
  if (status === 'connected') {
    if (health === 'failed') return <CardState tone="warning">{t('connectorsSpace.state.failed')}</CardState>;
    if (health === 'held') return <CardState tone="warning">{t('connectorsSpace.state.held')}</CardState>;
    return (
      <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[12.5px] text-muted-foreground">
        <Check className="size-3.5 text-success" aria-hidden /> {t('apps.status.connected')}
      </span>
    );
  }
  // Without the right to connect, the card only says where it stands.
  if (actions && !actions.canManage) {
    return status === 'consent'
      ? <CardState tone="warning">{t('pluginsArea.connectors.signIn')}</CardState>
      : <CardState>{t('apps.details.status.available')}</CardState>;
  }
  return (
    <Button
      size="sm"
      variant={status === 'consent' ? 'default' : 'secondary'}
      className="h-8 shrink-0 gap-1.5 px-3"
      disabled={status === 'connecting'}
      aria-label={status === 'consent'
        ? t('connectorsSpace.card.reconnectNamed', { name: host.app.name })
        : t('connectorsSpace.card.connectNamed', { name: host.app.name })}
      onClick={() => void host.connect()}
    >
      {status === 'connecting' ? <Loader2 className="size-3.5 animate-spin" /> : <Plus className="size-3.5" />}
      {/* A sign-in still to give reads as it does in the list of connected ones. */}
      {status === 'consent' ? t('connectorsSpace.repair.signin') : t('apps.action.connect')}
    </Button>
  );
}

/** The product's card: the publisher's mark, name and line, who uses it, the one action its state allows. */
export function ProductAppCard(): ReactElement | null {
  const host = useAppCard();
  const actions = useOptionalConnectorActions();
  if (!host) return null;
  const { app } = host;
  return (
    <article data-app-card-product={app.slug} className="relative flex min-w-0 flex-col gap-3 rounded-[20px] bg-card p-4 transition-colors hover:bg-muted/60">
      <div className="flex min-w-0 items-center gap-3">
        <AppIcon icon={app.icon} />
        <div className="min-w-0">
          {/* The whole card leads to the connector's page; the action sits above. */}
          <Link
            href={connectorHref(app.mcpId)}
            className="block truncate text-[14.5px] font-semibold after:absolute after:inset-0 after:rounded-[20px] focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ring"
          >
            {app.name}
          </Link>
          {app.publisher !== app.name && <div className="truncate text-[12.5px] text-muted-foreground">{app.publisher}</div>}
        </div>
      </div>
      <p className="m-0 line-clamp-2 flex-1 text-[13.5px] text-muted-foreground">{app.tagline}</p>
      <div className="flex min-h-[34px] flex-wrap items-center justify-between gap-2">
        {actions?.holders(app.mcpId)}
        <span className="relative z-[1] ml-auto inline-flex"><CardAction host={host} /></span>
      </div>
    </article>
  );
}
