
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginStandaloneDecl

> **PluginStandaloneDecl** = `object`

API 30 — `kind: page` only: the plugin's page installed as an app of the
system, with its own window, name and icon (Dock, taskbar, launcher).

- `enabled`: offered as an app; `false` keeps the block without offering it.
- `route`: the page the window opens, RELATIVE to the plugin's `route`:
  `''` for the page itself, else lowercase segments (`inbox`, `inbox/unread`).
  Never a leading `/`, a host, a scheme, a query, `..`, a space or a control
  character.
- `defaultName`: the name offered at install, one that is a valid file name
  on Windows, macOS and Linux (1 to 64 characters).
- `icon`: an SVG or PNG file of the package (`app-icon.svg`).
- `minSize`: the smallest size of the window, in pixels.
- `permissions`: what the window may ask the desktop for.

The block refuses keys it does not know.

## Properties

### defaultName

> **defaultName**: `string`

***

### enabled

> **enabled**: `boolean`

***

### icon

> **icon**: `string`

***

### minSize?

> `optional` **minSize?**: `object`

#### height

> **height**: `number`

#### width

> **width**: `number`

***

### permissions

> **permissions**: [`PluginStandalonePermission`](PluginStandalonePermission.md)[]

***

### route

> **route**: `string`
