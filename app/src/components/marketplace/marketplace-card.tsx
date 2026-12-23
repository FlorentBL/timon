'use client';

/**
 * A card of the plugin catalog, and the host that paints it. The host
 * (`MarketplaceCardHost`) puts one plugin in context and paints the
 * `marketplace.card` slot's occupant: the product's card while no plugin took
 * the slot, or when the module that registers it is off. The product's card
 * is the gallery's own `PluginCard` (plan §10.12: no second card), led to the
 * plugin's page instead of the detail sheet, with its Install as an icon
 * button in the switch's place.
 */
import type { ReactElement } from 'react';
import { Download, Loader2 } from 'lucide-react';
import { PluginCard } from '@/components/plugin-card';
import { Button } from '@/components/ui/button';
import { SlotSingle, useSlotEntries } from '@/lib/plugin-host/render';
import { MARKETPLACE_CARD_SLOT } from '@/lib/plugin-host/slots';
import { t } from '@/lib/i18n';
import { MarketplaceCardProvider, useMarketplaceCard, type MarketplaceCardValue } from './marketplace-context';

export function MarketplaceCardHost({ value }: { value: MarketplaceCardValue }): ReactElement {
  const claimed = useSlotEntries(MARKETPLACE_CARD_SLOT).length > 0;
  return (
    <MarketplaceCardProvider value={value}>
      {claimed ? <SlotSingle name={MARKETPLACE_CARD_SLOT} /> : <ProductMarketplaceCard />}
    </MarketplaceCardProvider>
  );
}

/** The default occupant of `marketplace.card`: no props, it reads `useMarketplaceCard()`. */
export function ProductMarketplaceCard(): ReactElement | null {
  const host = useMarketplaceCard();
  if (!host) return null;
  const { card, install, installing, state } = host;
  // An update is applied from the plugin's page, where what the version adds is shown first.
  const label = t('pluginsPage.discover.installNamed', { name: card.label });
  const Icon = installing ? Loader2 : Download;
  const action = install && state === 'available'
    ? (
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="h-8 w-8"
        disabled={installing}
        onClick={install}
        aria-label={label}
        title={label}
      >
        <Icon className={installing ? 'animate-spin' : undefined} aria-hidden />
      </Button>
    )
    : undefined;
  return <PluginCard plugin={card} onOpen={host.open} action={action} />;
}
