import React from 'react'
import { Button, createTranslator, useMarketplaceCard, useMarketplacePage } from '@timon/ui'

// A plugin ships its own strings: the product's keys are not part of the contract.
const t = createTranslator({
  en: {
    install: 'Install {name}',
    installed: 'Installed',
    update: 'Update {version}',
    refused: 'Not offered',
    asks: '{count, plural, =0 {Asks for no permission} one {Asks for # permission} other {Asks for # permissions}}',
    title: 'At a glance',
  },
  fr: {
    install: 'Installer {name}',
    installed: 'Installé',
    update: 'Mise à jour {version}',
    refused: 'Non proposé',
    asks: '{count, plural, =0 {Ne demande aucune permission} one {Demande # permission} other {Demande # permissions}}',
    title: 'En bref',
  },
})

/**
 * A replacement of the catalog's card: one compact row per plugin, the
 * information at the left, one icon button at the right.
 *
 * `marketplace.card` is a `single` slot declared at boot, whose default
 * occupant is the gallery's card (`fallback`). Registering here claims every
 * card of the Discover tab and of a publisher's page at once; removing the
 * plugin gives the product's cards back.
 *
 * The component receives no props: it reads its plugin with
 * `useMarketplaceCard()`. What a replacement must respect:
 *   - `open()` leads to the plugin's page, `install()` opens the product's
 *     consent sheet: never call the daemon from the card;
 *   - `install` is `null` when the plugin is not offered here, or when the
 *     reader may not install: offer nothing then;
 *   - never load an address of the catalog (its page's icon included):
 *     everything it says reaches the browser through the daemon.
 */
function CompactCatalogCard() {
  const host = useMarketplaceCard()
  if (!host) return null
  const { card, state } = host
  const status = state === 'update' && card.update
    ? t('update', { version: card.update.version })
    : state === 'installed' ? t('installed') : state === 'refused' ? (card.blockedReason ?? t('refused')) : card.version
  return React.createElement('div', {
    'data-marketplace-card': card.id,
    className: 'flex items-center gap-3 rounded-lg bg-card px-3 py-2',
  },
    React.createElement('button', {
      type: 'button',
      onClick: host.open,
      className: 'flex min-w-0 flex-1 flex-col text-left',
    },
      React.createElement('span', { className: 'truncate text-sm font-medium' }, card.label),
      React.createElement('span', {
        className: state === 'refused' && card.revoked ? 'truncate text-xs text-destructive' : 'truncate text-xs text-muted-foreground',
      }, status)),
    host.install && React.createElement(Button, {
      type: 'button',
      size: 'sm',
      variant: 'ghost',
      disabled: host.installing,
      onClick: host.install,
      'aria-label': t('install', { name: card.label }),
      title: t('install', { name: card.label }),
      'data-marketplace-card-action': 'install',
    }, '↓'))
}

/**
 * A block of a plugin's page (`marketplace.plugin.section`, a list): it reads
 * the page with `useMarketplacePage()`, as the page itself does. Nothing is
 * painted before the page is read.
 */
function AtAGlance() {
  const page = useMarketplacePage()
  if (!page || !page.plugin) return null
  const permissions = page.entry ? page.entry.permissions : page.plugin.permissions
  return React.createElement('section', { 'data-marketplace-section': 'at-a-glance', className: 'flex flex-col gap-2' },
    React.createElement('h2', { className: 'm-0 text-xs font-medium text-muted-foreground' }, t('title')),
    React.createElement('p', { className: 'm-0 rounded-xl bg-card px-4 py-3 text-sm' }, t('asks', { count: permissions.length })))
}

export function apply(ctx) {
  const disposers = [
    ctx.slots.register({ slot: 'marketplace.card' }, CompactCatalogCard),
    ctx.slots.register({ slot: 'marketplace.plugin.section', key: 'at-a-glance' }, AtAGlance),
  ]
  return () => { for (const dispose of disposers) dispose() }
}
