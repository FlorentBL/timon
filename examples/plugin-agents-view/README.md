# plugin-agents-view

Adds a view to the **Agents** page (slot `agents.view`), listed in its view
selector at the top of the page, beside Canvas and Projects. It is the
starting point of a view of your own: a 3D scene, a table, a timeline. It
also adds an entry that opens the view to each workspace's menu on the canvas
(slot `agents.workspace.menu`).

`agents.view` is a keyed slot. The key is the view's name in the address
(`/agents?view=orbit`: lowercase letters, digits, `.`, `_`, `:` and `-`), and
`view` says how the selector lists it (client API 23):

- `label`: the name beside the picto, 40 characters at most, in your own
  translation;
- `icon`: SVG markup or the URL of an SVG, painted as a mask in the theme's
  text colour;
- `order`: its place in the selector, lower first. The product's views take
  10, 20 and 30; a view that gives none comes after the ones that do.

The component takes no props and is mounted only while its view is on screen.
The page keeps its top bar, side menu, widget rails, selector and action bar
around it, floating over the body: fill the body (`position: absolute;
inset: 0`) and keep your content clear of them with `--timon-topbar-h`,
`--timon-nav-w` and the bottom 80 px.

`useAgentsView()` from `@timon/ui` reads the page: `active` (the key on
screen), `views` (`key`, `label`, `icon`, in the selector's order) and
`select(key)`, which shows another view and writes it in the address. It
returns `null` outside the Agents page.

A host older than API 23 has no selector: the view is still mounted at its
address, and `useAgentsView` is missing there, which is why this manifest
declares `apiVersion: 23`. A view that only registers, without the hook, can
keep an older `apiVersion`.

Details in [Slots](../../public-docs/docs/plugins/slots.md), under `agents.view`.

## Add an action for every Agents view

Add `"agents.action"` to `timon.client.slots` and register an item in `apply`.
The item's component stays mounted when the menu closes, so it can keep a
portaled dialog open. Here the item uses the same view hook as the example.
`MenuActionItem` draws the entry like the product's own. Its `icon` needs no
colour: it is dimmed at rest and takes the entry's colour on hover and focus.

```js
import { MenuActionItem, useAgentsView } from '@timon/ui'

function OrbitIcon() {
  return h('svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, 'aria-hidden': true },
    h('circle', { cx: 12, cy: 12, r: 3 }), h('circle', { cx: 12, cy: 12, r: 9 }));
}

function OpenOrbit() {
  const page = useAgentsView();
  return h(MenuActionItem, { icon: h(OrbitIcon), onClick: () => page?.select('orbit') }, 'Open Orbit');
}

const disposeAction = ctx.slots.register({ slot: 'agents.action' }, OpenOrbit);
```

Call `disposeAction()` from your plugin's cleanup. For a full menu-content
replacement, declare `agents.action.menu`, use `useAgentsActionMenu()` from
`@timon/ui` to run the product's actions and render `Slot` with
`name: 'agents.action'` to include the other plugins' items.

## Replace the workspace selector of the canvas

The wheel of cards at the bottom of the **Canvas** view is the product's
occupant of the single slot `agents.workspace.selector`. Add the slot to
`timon.client.slots` and register a component to paint your own: the canvas
keeps the filter, the dimming, the camera and the place, your component only
shows the choices and calls `select`.

```js
import { useAgentsWorkspaceSelector } from '@timon/ui'

function WorkspaceTabs() {
  const selector = useAgentsWorkspaceSelector();
  if (!selector) return null;
  // The box the canvas gives you ignores the pointer: turn it back on.
  return h('div', { role: 'group', style: { pointerEvents: 'auto', display: 'flex', gap: 4, justifyContent: 'center' } },
    selector.workspaces.map((choice) => h('button', {
      key: choice.key,
      type: 'button',
      'aria-pressed': choice.key === selector.active,
      onClick: () => selector.select(choice.key),
    }, `${choice.name} (${choice.agents})`)));
}

const disposeSelector = ctx.slots.register({ slot: 'agents.workspace.selector' }, WorkspaceTabs);
```

`choice.key` is the workspace's slug, `*` for every workspace and `-` for what
belongs to none. `selector.create()` and `selector.edit(key)` open the
product's dialogs when `selector.canManage` is true.

## Add an entry to a workspace's menu

The template also registers `OpenInOrbit` in the list slot
`agents.workspace.menu`, declared next to `agents.view` in
`timon.client.slots`. Right-click a workspace's node on the canvas (or pick
**Workspace …** in its lead's menu): the entry is painted after the product's,
for whichever workspace the menu opened on.

```js
import { MenuActionItem, useAgentsView, useAgentsWorkspaceMenu } from '@timon/ui'

function OpenInOrbit() {
  const page = useAgentsView();
  const menu = useAgentsWorkspaceMenu();
  if (!menu || menu.workspace.projects.length === 0) return null;
  return h(MenuActionItem, { icon: h(OrbitIcon), onClick: () => page?.select('orbit') }, 'Open in Orbit');
}

const disposeEntry = ctx.slots.register({ slot: 'agents.workspace.menu' }, OpenInOrbit);
```

`useAgentsWorkspaceMenu()` returns `workspace` (`slug`, `name`, `color`,
`lead`, `projects`), `focused` (the canvas shows that workspace alone) and
`canManage`, or `null` outside the slot. Return `null` to stay out of a
workspace's menu. In that menu `MenuActionItem` becomes one of the menu's own
items: the arrow keys reach it, its picto follows the highlighted entry, and
choosing it closes the menu, which unmounts the entry. For a confirmation, call
`confirmAction` from `@timon/ui` rather than painting a dialog of your own.

The package deliberately ships no `SIGNATURE` file.
