# plugin-gallery-pieces

Redraws the pieces the screens of the Plugins area share, on every screen at
once:

| Slot | Hook | What it draws |
|---|---|---|
| `plugins.tile` | `usePluginTile()` | a plugin's tile, in three sizes |
| `plugins.row` | `usePluginRow()` | one plugin of a list, with its single action |
| `plugins.install` | `usePluginInstallButton()` | Install or Update, with its steps |
| `plugins.empty` | `usePluginEmptyState()` | a list with nothing to show |
| `plugins.bento` | `usePluginBento()` | the cards at the head of Discover |
| `items.tile` | `useItemTile()` | the tile of a connector or a skill |
| `items.row` | `useItemRow()` | one connector or skill of a list |
| `items.page` | `useItemPage()` | the page of one connector or skill |

All are `single` slots declared at boot; Timon's own piece is the default
occupant and comes back when the plugin is removed. The components take no
props and read their hook from `@timon/ui` (client API 35). The host keeps
every read and every gesture: `run()` opens Timon's consent sheet, `open()`
leads to the plugin's page, and a replacement never calls the daemon.

A row whose plugin Timon revoked (`plugin.revoked`) must keep reading in red.

What a replacement must respect is in [Slots](../../public-docs/docs/plugins/slots.md),
under `plugins.tile`.

The package deliberately ships no `SIGNATURE` file.
