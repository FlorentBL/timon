import React from 'react'
import { MenuActionItem, createTranslator, useAgentsView, useAgentsWorkspaceMenu } from '@timon/ui'

// A plugin ships its own strings: the product's keys are not part of the contract.
const t = createTranslator({
  en: {
    label: 'Orbit',
    title: 'Your view of the agents',
    body: 'This is the body of the Agents page. Draw anything here: a 3D scene, a table, a timeline.',
    others: 'Other views',
    openInOrbit: 'Open in Orbit',
  },
  fr: {
    label: 'Orbite',
    title: 'Votre vue des agents',
    body: 'Ceci est le corps de la page Agents. Dessinez-y ce que vous voulez : une scène 3D, un tableau, une frise.',
    others: 'Autres vues',
    openInOrbit: 'Ouvrir dans Orbite',
  },
})

// The picto of the view in the selector: SVG markup (or the URL of an SVG),
// painted as a mask in the theme's text colour, so only its shape counts.
const ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#000" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="2.5"/><ellipse cx="12" cy="12" rx="9.5" ry="4.5"/><ellipse cx="12" cy="12" rx="4.5" ry="9.5"/></svg>'

/**
 * A view of the Agents page.
 *
 * `agents.view` is a KEYED slot: the key is the view's name in the address
 * (`/agents?view=orbit`), and the page lists every entry of the slot in its
 * view selector, at the top of the page. The component receives no props and is
 * mounted only while its view is the one on screen.
 *
 * The page keeps its chrome around the view: the top bar, the side menu, the
 * widget rails on both sides, the view selector under the top bar and the
 * action bar at the bottom. They float over the body, so the view fills it
 * (`position: absolute; inset: 0`) and keeps its own content clear of them:
 * `--timon-topbar-h` and `--timon-nav-w` are the sizes of the top bar and of
 * the menu, `--timon-agents-switch-h` the band of the view selector, and the
 * bottom 80 px belong to the page's bars.
 *
 * `useAgentsView()` reads the page: `active` (the key on screen), `views`
 * (every view, in the selector's order: `key`, `label`, `icon`) and
 * `select(key)`, which shows another view and writes it in the address.
 */
function OrbitView() {
  const page = useAgentsView()
  const others = (page?.views ?? []).filter((view) => view.key !== page?.active)
  return React.createElement('section', {
    'data-example-agents-view': page?.active ?? '',
    style: {
      position: 'absolute',
      inset: 0,
      overflowY: 'auto',
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 12,
      textAlign: 'center',
      padding: 'calc(var(--timon-topbar-h, 56px) + 16px + var(--timon-agents-switch-h, 0px)) 16px 96px calc(var(--timon-nav-w, 56px) + 16px)',
    },
  },
  React.createElement('h1', { style: { fontSize: 18, fontWeight: 600 } }, t('title')),
  React.createElement('p', { style: { maxWidth: 420, fontSize: 14, color: 'hsl(var(--muted-foreground))' } }, t('body')),
  others.length > 0 && React.createElement('div', {
    role: 'group',
    'aria-label': t('others'),
    style: { display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 8 },
  },
  ...others.map((view) => React.createElement('button', {
    key: view.key,
    type: 'button',
    'data-example-open-view': view.key,
    onClick: () => page?.select(view.key),
    style: {
      padding: '6px 12px',
      borderRadius: 8,
      fontSize: 12,
      fontWeight: 500,
      background: 'hsl(var(--muted))',
      color: 'hsl(var(--foreground))',
    },
  }, view.label))))
}

/**
 * An entry of a workspace's menu on the canvas (right click on the
 * workspace's node, or "Workspace …" in its lead's menu).
 *
 * `agents.workspace.menu` is a LIST slot: the entry is registered once and
 * painted, after the product's entries, for whichever workspace the menu
 * opened on. `useAgentsWorkspaceMenu()` names it: `workspace` (`slug`,
 * `name`, `color`, `lead`, `projects`), `focused` (the canvas shows it
 * alone) and `canManage`. `MenuActionItem` makes the entry one of the menu's
 * items: the arrow keys reach it, its picto follows the hovered entry, and
 * the menu closes once it is chosen, unmounting the entry with it.
 */
function OpenInOrbit() {
  const page = useAgentsView()
  const menu = useAgentsWorkspaceMenu()
  // Nothing to show for a workspace without projects.
  if (!menu || menu.workspace.projects.length === 0) return null
  return React.createElement(MenuActionItem, {
    icon: React.createElement('span', {
      style: { width: 12, height: 12, borderRadius: 999, background: menu.workspace.color ?? 'currentColor' },
    }),
    'data-example-workspace-entry': menu.workspace.slug,
    onClick: () => page?.select('orbit'),
  }, t('openInOrbit'))
}

export function apply(ctx) {
  const disposeView = ctx.slots.register(
    // `order` places the view in the selector: the product's own take 10
    // (Canvas) and 20 (Projects). Without it, after them.
    { slot: 'agents.view', key: 'orbit', view: { label: t('label'), icon: ICON, order: 40 } },
    OrbitView,
  )
  const disposeEntry = ctx.slots.register({ slot: 'agents.workspace.menu' }, OpenInOrbit)
  return () => { disposeEntry(); disposeView() }
}
