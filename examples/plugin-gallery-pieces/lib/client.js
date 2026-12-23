import React from 'react'
import {
  BrandMark, Button, createTranslator, usePluginEmptyState, usePluginInstallButton, usePluginRow, usePluginTile,
} from '@timon/ui'

// A plugin ships its own strings: the product's keys are not part of the contract.
const t = createTranslator({
  en: { install: 'Get', reading: 'Checking…', update: 'Update', installed: 'Installed', named: 'Get {name}' },
  fr: { install: 'Obtenir', reading: 'Vérification…', update: 'Mettre à jour', installed: 'Installé', named: 'Obtenir {name}' },
})

/**
 * The four `single` slots of the Plugins area, each declared at boot with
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

export function apply(ctx) {
  const disposers = [
    ctx.slots.register({ slot: 'plugins.tile' }, SquareTile),
    ctx.slots.register({ slot: 'plugins.row' }, CardRow),
    ctx.slots.register({ slot: 'plugins.install' }, GetButton),
    ctx.slots.register({ slot: 'plugins.empty' }, QuietEmpty),
  ]
  return () => { for (const dispose of disposers) dispose() }
}
