
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: ProviderBinaryDeclaration

> **ProviderBinaryDeclaration** = `object`

## Properties

### desktopBuilds?

> `readonly` `optional` **desktopBuilds?**: readonly [`ProviderDesktopBuild`](ProviderDesktopBuild.md)[]

***

### identity?

> `readonly` `optional` **identity?**: [`ProviderBinaryIdentity`](ProviderBinaryIdentity.md)

How the daemon tells this program from another one that goes by the same name (Cursor's `agent` and
grok's both land in `~/.local/bin`): checked before the program runs for a mission, a refusal naming
what it printed otherwise. Absent = the name is trusted, as before.

***

### install?

> `readonly` `optional` **install?**: `Readonly`\<`Partial`\<`Record`\<[`InstallPlatform`](InstallPlatform.md) \| `"any"`, [`ProviderInstallPlan`](ProviderInstallPlan.md)\>\>\>

Install plan per OS; `any` applies where the OS has no entry.

***

### names

> `readonly` **names**: readonly `string`[]

The names the program goes by, canonical first, aliases after: BARE names,
never a path (`cursor-agent`, `agent`). The manifest's `provider.binaries`
authorizes them at install; this lists what the daemon should look for.

***

### npmNative?

> `readonly` `optional` **npmNative?**: [`ProviderNpmNative`](ProviderNpmNative.md)

The program is published on npm as a Node launcher that only starts a native build shipped in its
package (Codex): when the resolved binary is that launcher, the daemon starts the native build
instead, for missions, sign-in, version and doctor alike. Absent = the resolved file runs as found.

***

### searchDirs?

> `readonly` `optional` **searchDirs?**: `Readonly`\<`Partial`\<`Record`\<[`InstallPlatform`](InstallPlatform.md) \| `"any"`, readonly `string`[]\>\>\>

Folders to search beyond the PATH, per OS, where the vendor's installer puts
the binary and a daemon's PATH forgets it. Templates: a leading `~` is the
home folder, `${NAME}` an environment variable (the folder is dropped when
unset); separators are always `/`. `A|B` lists alternatives: the first one that expands.

***

### serviceNeeds?

> `readonly` `optional` **serviceNeeds?**: readonly [`ProviderServiceNeed`](ProviderServiceNeed.md)[]

What the service that runs the daemon must provide for this binary to work.
