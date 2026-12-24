# plugin-gallery-pieces

Redraws the pieces the screens of the Plugins area and of the skills share, on
every screen at once:

| Slot | Hook | What it draws |
|---|---|---|
| `plugins.tile` | `usePluginTile()` | a plugin's tile, in three sizes |
| `plugins.cover` | `usePluginCover()` | the banner of a plugin's, connector's or skill's page |
| `plugins.row` | `usePluginRow()` | one plugin of a list, with its single action |
| `plugins.install` | `usePluginInstallButton()` | Install or Update, with its steps |
| `plugins.empty` | `usePluginEmptyState()` | a list with nothing to show |
| `plugins.bento` | `usePluginBento()` | the cards at the head of Discover |
| `plugins.worlds` | `usePluginWorlds()` | the two worlds: plugins with MCP connectors, skills |
| `plugins.types` | `usePluginTypes()` | the types as filters |
| `plugins.pro` | `usePluginPro()` | the call to Timon Pro: head of the offer, band on Discover, block on a Pro plugin's page |
| `items.tile` | `useItemTile()` | the tile of a connector or a skill |
| `items.row` | `useItemRow()` | one connector or skill of a list |
| `items.page` | `useItemPage()` | the page of one connector or skill |
| `skills.holders` | `useSkillHolders()` | the agents a skill can be given to |
| `skills.recipients` | `useSkillRecipients()` | who receives a skill, at every scope |
| `connectors.access` | `useConnectorAccess()` | who can use an MCP server: all of Timon, or some agents |

All are `single` slots declared at boot; Timon's own piece is the default
occupant and comes back when the plugin is removed. The components take no
props and read their hook from `@timon/ui` (client API 37). The host keeps
every read and every gesture: `run()` opens Timon's consent sheet, `open()`
leads to the plugin's page, and a replacement never calls the daemon. Rights
stay with the host too: a holder's `control` comes drawn, and the recipients of
a skill are written through `add`, `change` and `remove`.

A row whose plugin Timon revoked (`plugin.revoked`) must keep reading in red.

What a replacement must respect is in [Slots](../../public-docs/docs/plugins/slots.md),
under `plugins.tile`.

The package deliberately ships no `SIGNATURE` file.
