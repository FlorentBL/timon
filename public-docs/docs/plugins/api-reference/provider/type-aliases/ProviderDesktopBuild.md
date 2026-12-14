
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: ProviderDesktopBuild

> **ProviderDesktopBuild** = `object`

A build shipped by a desktop app next to the CLI: one folder per build under
`root`, the executable at `executable` inside it. The app deletes the old
folder on update, so a `host.binaries` pin into such a build goes stale on its
own and resolution falls back to detection instead of losing the CLI.

## Properties

### executable

> `readonly` **executable**: readonly `string`[]

Path of the executable inside a build's folder, one segment each.

***

### order

> `readonly` **order**: `"newest"` \| `"semver"`

`newest`: the most recently written executable first; `semver`: the highest version-named folder first.

***

### platform

> `readonly` **platform**: `"darwin"` \| `"win32"`

***

### root

> `readonly` **root**: `string`

Template of the folder that holds the builds (see `expandDirectory`).
