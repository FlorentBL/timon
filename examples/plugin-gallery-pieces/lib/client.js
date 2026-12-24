import React from 'react'
import {
  BrandMark, Button, createTranslator, useItemPage, useItemRow, useItemTile,
  usePluginBento, usePluginCover, usePluginEmptyState, usePluginInstallButton, usePluginRow, usePluginTile,
  usePluginPro, usePluginTypes, usePluginWorlds, useSkillHolders, useSkillRecipients, useConnectorAccess,
} from '@timon/ui'

// A plugin ships its own strings: the product's keys are not part of the contract.
const t = createTranslator({
  en: {
    install: 'Get', reading: 'Checking…', update: 'Update', installed: 'Installed', named: 'Get {name}',
    noAgent: 'No agent yet.', adds: 'Adds: {tools}', lacks: 'Would add: {tools}',
    recipients: 'Who receives this skill', loading: 'Loading…', failed: 'Unable to load.', nobody: 'Nobody yet.',
    everyAgent: 'Every agent', global: 'Every agent', project: 'Project', role: 'Agent role', agent: 'Agent',
    include: 'Listed', import: 'Pasted whole', exclude: 'Excluded',
    scope: 'Scope', target: 'Target', mode: 'Mode', modeOf: 'Mode for {name}', remove: 'Remove {name}',
    pick: 'Choose…', attach: 'Attach',
    whoCanUse: 'Who can use it?', allOfTimon: 'All of Timon', someAgents: 'Some agents',
  },
  fr: {
    install: 'Obtenir', reading: 'Vérification…', update: 'Mettre à jour', installed: 'Installé', named: 'Obtenir {name}',
    noAgent: 'Aucun agent pour l’instant.', adds: 'Ajoute : {tools}', lacks: 'Ajouterait : {tools}',
    recipients: 'Qui reçoit ce skill', loading: 'Chargement…', failed: 'Chargement impossible.', nobody: 'Personne pour l’instant.',
    everyAgent: 'Tous les agents', global: 'Tous les agents', project: 'Projet', role: 'Rôle d’agent', agent: 'Agent',
    include: 'Au catalogue', import: 'Collé en entier', exclude: 'Exclu',
    scope: 'Portée', target: 'Cible', mode: 'Mode', modeOf: 'Mode de {name}', remove: 'Retirer {name}',
    pick: 'Choisir…', attach: 'Rattacher',
    whoCanUse: 'Qui peut s’en servir ?', allOfTimon: 'Tout Timon', someAgents: 'Certains agents',
  },
})

/**
 * The `single` slots of the Plugins area and of the skill screens, each
 * declared at boot with Timon's own piece as its default occupant (`fallback`).
 * Registering one replaces it on every screen that paints it; removing the
 * plugin gives it back. No component receives props: each reads its value with
 * its hook.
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
        // A list that mixes types says which one this is: MCP stays written.
        plugin.refusal ?? [row.kindTag?.label, ...row.meta].filter(Boolean).join(' · '))),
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
        item.note ?? [row.kindTag?.label, ...row.meta, ...item.usedBy.map((agent) => agent.name)].filter(Boolean).join(' · '))),
    row.action)
}

/**
 * `plugins.cover`: the banner of a plugin's, connector's or skill's page.
 * Decorative. `background` is ready for a `style`: the host builds it from
 * validated colours only.
 */
function FlatCover() {
  const cover = usePluginCover()
  if (!cover) return null
  return React.createElement('div', {
    'aria-hidden': true,
    'data-flat-cover': cover.id,
    className: 'h-24 w-full overflow-hidden rounded-md',
    style: { background: cover.background },
  }, cover.imageUrl && React.createElement('img', { src: cover.imageUrl, alt: '', className: 'h-full w-full object-cover' }))
}

/** `items.page`: the page of one connector or skill, in a single column. */
function PlainItemPage() {
  const page = useItemPage()
  if (!page) return null
  return React.createElement('div', { 'data-plain-item': page.item.id, className: 'flex flex-col items-start gap-4' },
    React.createElement(Button, { type: 'button', size: 'sm', variant: 'ghost', onClick: page.back.run }, page.back.label),
    // The banner the host drew, itself a slot (`plugins.cover`).
    React.createElement('div', { className: 'w-full' }, page.cover),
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

/** Links side by side, the current one underlined: the two worlds and the types read the same way. */
function plainLinks(attribute, entries) {
  return React.createElement('nav', { [attribute]: true, className: 'mt-3 flex flex-wrap gap-x-4 gap-y-1 text-sm' },
    entries.map((entry) => React.createElement('a', {
      key: entry.id,
      href: entry.href,
      'aria-current': entry.current ? 'page' : undefined,
      className: entry.current ? 'font-semibold underline underline-offset-4' : 'text-muted-foreground',
    }, entry.count === null ? entry.label : `${entry.label} (${entry.count})`)))
}

/** `plugins.worlds`: plugins with their MCP connectors, or skills. */
function PlainWorlds() {
  const value = usePluginWorlds()
  if (!value) return null
  return plainLinks('data-plain-worlds', value.worlds.map((world) => ({ ...world, label: world.name })))
}

/** `plugins.types`: the types as filters. Their words already say MCP where it is. */
function PlainTypes() {
  const value = usePluginTypes()
  return value ? plainLinks('data-plain-types', value.types) : null
}

/**
 * `plugins.pro`: the call to Timon Pro, in all three places. The words and the
 * actions come chosen; an outside link opens apart.
 */
function PlainPro() {
  const value = usePluginPro()
  if (!value) return null
  return React.createElement('section', { 'data-plain-pro': value.variant, className: 'mt-3 flex flex-col gap-2 rounded-md bg-card px-4 py-3' },
    React.createElement(value.variant === 'hero' ? 'h1' : 'h2', { className: 'm-0 text-base font-semibold' }, value.title),
    React.createElement('p', { className: 'm-0 text-sm' }, value.text),
    value.status && React.createElement('p', { className: 'm-0 text-sm font-medium' }, value.status),
    React.createElement('div', { className: 'flex flex-wrap gap-x-4 text-sm' }, value.actions.map((action) => React.createElement('a', {
      key: action.id,
      href: action.href,
      target: action.external ? '_blank' : undefined,
      rel: action.external ? 'noopener noreferrer' : undefined,
      onClick: action.select,
      className: 'underline underline-offset-4',
    }, action.label))))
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

/**
 * `connectors.access`: who can use an MCP server. The host decides what may be
 * chosen and writes it: offer "All of Timon" only when `offersAll`, grey what
 * `disabled` says, and go through `setMode` and `check`.
 */
function PlainAccess() {
  const access = useConnectorAccess()
  if (!access) return null
  const { mode, offersAll, groups, disabled } = access
  /** @type {Array<typeof mode>} */
  const modes = offersAll || mode === 'all' ? ['all', 'some'] : ['some']
  return React.createElement('fieldset', { 'data-plain-access': '', className: 'm-0 flex min-w-0 flex-col gap-2 border-0 p-0' },
    React.createElement('legend', { className: 'p-0 text-sm font-semibold' }, t('whoCanUse')),
    modes.map((each) => React.createElement('label', { key: each, className: 'flex items-center gap-2 text-sm' },
      React.createElement('input', {
        type: 'radio', name: 'plain-access', checked: mode === each, disabled,
        onChange: () => access.setMode(each),
      }),
      t(each === 'all' ? 'allOfTimon' : 'someAgents'))),
    access.failed && React.createElement('p', { className: 'm-0 text-sm text-destructive' }, t('failed')),
    access.loading && React.createElement('p', { className: 'm-0 text-sm text-muted-foreground' }, t('loading')),
    access.listed && React.createElement('div', { className: 'flex max-h-56 flex-col gap-1 overflow-y-auto' },
      groups.map((group) => React.createElement('div', { key: group.id, className: 'flex flex-col gap-1' },
        React.createElement('span', { className: 'text-xs font-medium text-muted-foreground' }, group.label),
        group.agents.map((agent) => React.createElement('label', { key: agent.name, className: 'flex min-w-0 items-center gap-2 text-sm' },
          React.createElement('input', {
            type: 'checkbox', checked: agent.checked, disabled,
            onChange: (event) => access.check([agent.name], event.target.checked),
          }),
          agent.face,
          React.createElement('span', { className: 'truncate' }, agent.label)))))))
}

/**
 * `skills.holders`: the agents a skill can be given to. `control` is the box or
 * the switch Timon drew, with its rights: place it as given and label it.
 */
function PlainHolders() {
  const holders = useSkillHolders()
  if (!holders) return null
  if (holders.agents.length === 0) return React.createElement('p', { className: 'm-0 text-sm text-muted-foreground' }, t('noAgent'))
  return React.createElement('ul', { 'data-plain-holders': holders.skill, className: 'm-0 flex list-none flex-col gap-2 p-0' },
    holders.agents.map((agent) => React.createElement('li', {
      key: agent.name,
      className: 'flex min-w-0 items-center gap-3 rounded-xl bg-card px-3 py-2',
    },
      agent.control,
      React.createElement('label', { htmlFor: agent.controlId, className: 'flex min-w-0 flex-1 flex-col' },
        React.createElement('span', { className: 'truncate text-sm font-medium' }, agent.label),
        agent.note && React.createElement('span', { className: 'truncate text-xs text-muted-foreground' }, agent.note),
        agent.adds.length > 0 && React.createElement('span', { className: 'break-words text-xs text-warning' }, t('adds', { tools: agent.adds.join(', ') })),
        agent.lacks.length > 0 && React.createElement('span', { className: 'break-words text-xs text-muted-foreground' }, t('lacks', { tools: agent.lacks.join(', ') }))))))
}

const FIELD = 'h-8 rounded-md border border-input bg-field-page px-2 text-sm'

const nameOf = (row) => row.target === '' ? t('everyAgent') : row.label

function options(values) {
  return values.map((value) => React.createElement('option', { key: value, value }, t(value)))
}

/**
 * `skills.recipients`: who receives a skill. The rights are Timon's: grey what
 * `writable` refuses, show `locked`, and write through `add`, `change` and
 * `remove` only.
 */
function PlainRecipients() {
  const recipients = useSkillRecipients()
  if (!recipients) return null
  const { count, groups, busy } = recipients
  return React.createElement('section', { 'data-plain-recipients': recipients.skill, className: 'flex shrink-0 flex-col gap-2 px-3 pb-2 text-sm' },
    React.createElement(Button, { type: 'button', size: 'sm', variant: 'ghost', 'aria-expanded': recipients.open, onClick: recipients.toggle },
      count === null ? t('recipients') : `${t('recipients')} (${count})`),
    recipients.open && React.createElement('div', { className: 'flex max-h-72 flex-col gap-2 overflow-y-auto' },
      recipients.locked && React.createElement('p', { className: 'm-0 text-warning' }, recipients.locked),
      recipients.failed && React.createElement('p', { className: 'm-0 text-destructive' }, t('failed')),
      count === null && !recipients.failed && React.createElement('p', { className: 'm-0 text-muted-foreground' }, t('loading')),
      count !== null && groups.length === 0 && React.createElement('p', { className: 'm-0 text-muted-foreground' }, t('nobody')),
      groups.map((group) => React.createElement('div', { key: group.scope, className: 'flex flex-col gap-1' },
        React.createElement('span', { className: 'text-xs font-medium text-muted-foreground' }, t(group.scope)),
        group.rows.map((row) => React.createElement('div', { key: row.id, className: 'flex items-center gap-2' },
          React.createElement('span', { className: 'min-w-0 flex-1 truncate' }, nameOf(row)),
          React.createElement('select', {
            'aria-label': t('modeOf', { name: nameOf(row) }),
            className: FIELD,
            value: row.kind,
            disabled: busy || !group.writable,
            onChange: (event) => recipients.change(row.id, event.target.value),
          }, options(group.kinds)),
          React.createElement(Button, {
            type: 'button', size: 'sm', variant: 'ghost',
            disabled: busy || !group.writable,
            onClick: () => recipients.remove(row.id),
          }, t('remove', { name: nameOf(row) })))))),
      React.createElement(AddRecipient, { recipients })))
}

function AddRecipient({ recipients }) {
  const [scope, setScope] = React.useState('agent')
  const [target, setTarget] = React.useState('')
  const [kind, setKind] = React.useState('include')
  const picked = recipients.scopes.find((entry) => entry.scope === scope)
  const ready = picked.writable && !recipients.busy && picked.kinds.includes(kind)
    && (scope === 'global' ? !picked.taken : picked.targets.some((entry) => entry.id === target))
  return React.createElement('div', { className: 'flex flex-wrap items-center gap-2' },
    React.createElement('select', {
      'aria-label': t('scope'),
      className: FIELD,
      value: scope,
      onChange: (event) => { setScope(event.target.value); setTarget(''); setKind('include') },
    }, recipients.scopes.map((entry) => React.createElement('option', { key: entry.scope, value: entry.scope, disabled: !entry.writable }, t(entry.scope)))),
    scope !== 'global' && React.createElement('select', {
      'aria-label': t('target'),
      className: FIELD,
      value: target,
      disabled: !picked.writable,
      onChange: (event) => setTarget(event.target.value),
    },
      React.createElement('option', { value: '' }, t('pick')),
      picked.targets.map((entry) => React.createElement('option', { key: entry.id, value: entry.id }, entry.label))),
    React.createElement('select', {
      'aria-label': t('mode'),
      className: FIELD,
      value: kind,
      disabled: !picked.writable,
      onChange: (event) => setKind(event.target.value),
    }, options(picked.kinds)),
    React.createElement(Button, {
      type: 'button', size: 'sm', variant: 'secondary',
      disabled: !ready,
      onClick: () => { void recipients.add(scope, target, kind).then((written) => { if (written) setTarget('') }) },
    }, t('attach')),
    recipients.error && React.createElement('p', { role: 'alert', className: 'm-0 text-destructive' }, recipients.error))
}

export function apply(ctx) {
  const disposers = [
    ctx.slots.register({ slot: 'plugins.tile' }, SquareTile),
    ctx.slots.register({ slot: 'plugins.cover' }, FlatCover),
    ctx.slots.register({ slot: 'plugins.row' }, CardRow),
    ctx.slots.register({ slot: 'plugins.install' }, GetButton),
    ctx.slots.register({ slot: 'plugins.empty' }, QuietEmpty),
    ctx.slots.register({ slot: 'plugins.bento' }, PlainBento),
    ctx.slots.register({ slot: 'plugins.worlds' }, PlainWorlds),
    ctx.slots.register({ slot: 'plugins.types' }, PlainTypes),
    ctx.slots.register({ slot: 'plugins.pro' }, PlainPro),
    ctx.slots.register({ slot: 'items.tile' }, SquareItemTile),
    ctx.slots.register({ slot: 'items.row' }, CardItemRow),
    ctx.slots.register({ slot: 'items.page' }, PlainItemPage),
    ctx.slots.register({ slot: 'skills.holders' }, PlainHolders),
    ctx.slots.register({ slot: 'skills.recipients' }, PlainRecipients),
    ctx.slots.register({ slot: 'connectors.access' }, PlainAccess),
  ]
  return () => { for (const dispose of disposers) dispose() }
}
