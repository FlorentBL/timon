import React from 'react'
import {
  BrandMark, Button, createTranslator, useItemPage, useItemRow, useItemTile,
  usePluginBento, usePluginEmptyState, usePluginInstallButton, usePluginRow, usePluginTile,
} from '@timon/ui'

// A plugin ships its own strings: the product's keys are not part of the contract.
const t = createTranslator({
  en: { install: 'Get', reading: 'Checking…', update: 'Update', installed: 'Installed', named: 'Get {name}' },
  fr: { install: 'Obtenir', reading: 'Vérification…', update: 'Mettre à jour', installed: 'Installé', named: 'Obtenir {name}' },
})

/**
 * The eight `single` slots of the Plugins area, each declared at boot with
 * Timon's own piece as its default occupant (`fallback`). Registering one
 * replaces it on every screen of the area; removing the plugin gives it back.
 * No component receives props: each reads its value with its hook.
 */

/** `plugins.tile`: a square tile, the catalog's picture, else a provider's logo or the plugin's initial. */
function SquareTile() {
  const tile = usePluginTile()
  const [broken, setBroken] = React.useState(null)
  if (!tile) return null
  const size = tile.size === 'lg' ? 'h-20 w-20 text-2xl' : tile.size === 'sm' ? 'h-9 w-9 text-sm' : 'h-11 w-11'
  const image = tile.imageUrl && tile.imageUrl !== broken
    ? React.createElement('img', {
        src: tile.imageUrl,
        alt: '',
        className: 'h-full w-full object-cover',
        onError: () => setBroken(tile.imageUrl),
      })
    : null
  return React.createElement('span', {
    'aria-hidden': true,
    'data-square-tile': tile.id,
    className: `grid shrink-0 place-items-center overflow-hidden rounded-md bg-muted font-semibold ${size}`,
  }, image ?? (tile.brand ? React.createElement(BrandMark, { brand: tile.brand, className: 'h-5 w-5' }) : tile.name.slice(0, 1).toUpperCase()))
}

/**
 * `plugins.row`: the information at the left, the row's one action at the
 * right. `tile` and `action` are nodes the host drew: place them as given.
 * `open()` leads to the plugin's page.
 */
function CardRow() {
  const row = usePluginRow()
  if (!row) return null
  const { plugin } = row
  return React.createElement('div', {
    'data-card-row': plugin.id,
    className: 'flex min-w-0 items-center gap-3 rounded-xl bg-card px-3 py-2',
  },
    row.tile,
    React.createElement('a', {
      href: row.href,
      onClick: (event) => { event.preventDefault(); row.open() },
      className: 'flex min-w-0 flex-1 flex-col',
    },
      React.createElement('span', { className: 'truncate text-sm font-medium' }, plugin.name),
      React.createElement('span', { className: 'truncate text-xs text-muted-foreground' },
        plugin.refusal ?? row.meta.join(' · '))),
    row.action)
}

/** `plugins.install`: `run()` opens Timon's consent sheet; never call the daemon from here. */
function GetButton() {
  const button = usePluginInstallButton()
  if (!button) return null
  if (button.step === 'installed') {
    return React.createElement('span', { 'data-get': 'installed', className: 'text-sm text-muted-foreground' }, t('installed'))
  }
  if (!button.run && button.step !== 'reading') return null
  return React.createElement(Button, {
    type: 'button',
    size: 'sm',
    variant: 'ghost',
    disabled: button.step === 'reading',
    onClick: button.run ?? undefined,
    'aria-label': button.step === 'install' ? t('named', { name: button.name }) : undefined,
    'data-get': button.step,
  }, t(button.step === 'reading' ? 'reading' : button.step === 'update' ? 'update' : 'install'))
}

/** `plugins.empty`: a list with nothing to show. */
function QuietEmpty() {
  const empty = usePluginEmptyState()
  if (!empty) return null
  return React.createElement('div', { 'data-quiet-empty': true, className: 'flex flex-col items-start gap-2 py-8' },
    React.createElement('p', { className: 'm-0 text-sm font-medium' }, empty.title),
    empty.text && React.createElement('p', { className: 'm-0 text-sm text-muted-foreground' }, empty.text),
    empty.action && React.createElement(Button, { type: 'button', size: 'sm', variant: 'ghost', onClick: empty.action.run }, empty.action.label))
}

/** `items.tile`: the same square for a connector or a skill, on the publisher's colour when it has a logo. */
function SquareItemTile() {
  const tile = useItemTile()
  if (!tile) return null
  const size = tile.size === 'lg' ? 'h-20 w-20 text-2xl' : tile.size === 'sm' ? 'h-9 w-9 text-sm' : 'h-11 w-11'
  return React.createElement('span', {
    'aria-hidden': true,
    'data-square-item': tile.id,
    className: `grid shrink-0 place-items-center rounded-md bg-muted font-semibold ${size}`,
    style: tile.logo ? { boxShadow: `inset 0 -3px 0 ${tile.logo.color}` } : undefined,
  }, tile.logo ? tile.logo.monogram : tile.name.slice(0, 1).toUpperCase())
}

/** `items.row`: one connector or skill of a list. `tile` and `action` are nodes the host drew. */
function CardItemRow() {
  const row = useItemRow()
  if (!row) return null
  const { item } = row
  return React.createElement('div', {
    'data-card-item': item.id,
    // In a grid the card wraps its action under the words; a line keeps it on the right.
    className: `flex min-w-0 items-center gap-3 rounded-xl bg-card px-3 py-2${row.layout === 'card' ? ' flex-wrap content-start' : ''}`,
  },
    row.tile,
    React.createElement('a', {
      href: row.href,
      onClick: (event) => { event.preventDefault(); row.open() },
      className: 'flex min-w-0 flex-1 flex-col',
    },
      React.createElement('span', { className: 'truncate text-sm font-medium' }, item.name),
      React.createElement('span', { className: 'truncate text-xs text-muted-foreground' },
        item.note ?? [...row.meta, ...item.usedBy.map((agent) => agent.name)].join(' · '))),
    row.action)
}

/** `items.page`: the page of one connector or skill, in a single column. */
function PlainItemPage() {
  const page = useItemPage()
  if (!page) return null
  return React.createElement('div', { 'data-plain-item': page.item.id, className: 'flex flex-col items-start gap-4' },
    React.createElement(Button, { type: 'button', size: 'sm', variant: 'ghost', onClick: page.back.run }, page.back.label),
    page.tile,
    React.createElement('h1', { className: 'm-0 text-xl font-semibold' }, page.item.name),
    page.item.description && React.createElement('p', { className: 'm-0 text-sm' }, page.item.description),
    page.action,
    page.tabs.length > 1 && React.createElement('div', { className: 'flex flex-wrap gap-1' },
      page.tabs.map((tab) => React.createElement(Button, {
        key: tab.id,
        type: 'button',
        size: 'sm',
        variant: tab.id === page.tab ? 'secondary' : 'ghost',
        'aria-pressed': tab.id === page.tab,
        onClick: () => page.selectTab(tab.id),
      }, tab.label))),
    page.body,
    page.aside)
}

/**
 * `plugins.bento`: the head of Discover as a plain list. The cards are already
 * chosen; a card with no `href` is a plugin that is not there yet.
 */
function PlainBento() {
  const bento = usePluginBento()
  if (!bento) return null
  return React.createElement('ul', { 'data-plain-bento': true, className: 'm-0 mt-4 flex list-none flex-col gap-2 p-0' },
    bento.cards.map((card) => React.createElement('li', {
      key: card.id,
      className: 'flex min-w-0 items-center gap-3 rounded-xl bg-card px-3 py-2',
    },
      React.createElement(card.href ? 'a' : 'div', { href: card.href ?? undefined, className: 'flex min-w-0 flex-1 flex-col' },
        React.createElement('span', { className: 'truncate text-sm font-medium' }, card.title),
        React.createElement('span', { className: 'truncate text-xs text-muted-foreground' }, card.note ?? card.text)),
      card.action)))
}

export function apply(ctx) {
  const disposers = [
    ctx.slots.register({ slot: 'plugins.tile' }, SquareTile),
    ctx.slots.register({ slot: 'plugins.row' }, CardRow),
    ctx.slots.register({ slot: 'plugins.install' }, GetButton),
    ctx.slots.register({ slot: 'plugins.empty' }, QuietEmpty),
    ctx.slots.register({ slot: 'plugins.bento' }, PlainBento),
    ctx.slots.register({ slot: 'items.tile' }, SquareItemTile),
    ctx.slots.register({ slot: 'items.row' }, CardItemRow),
    ctx.slots.register({ slot: 'items.page' }, PlainItemPage),
  ]
  return () => { for (const dispose of disposers) dispose() }
}
