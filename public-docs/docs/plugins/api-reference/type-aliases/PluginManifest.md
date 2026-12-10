
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginManifest

> **PluginManifest** = `object`

A plugin manifest once read: `kind` is always a list, deduced when the
package omits it.

## Properties

### apiVersion

> **apiVersion**: `number`

***

### author?

> `optional` **author?**: `string`

***

### backends?

> `optional` **backends?**: `unknown`[]

***

### categories?

> `optional` **categories?**: `string`[]

API 29 — one to three lowercase slugs (`productivity`); the marketplace owns the list and files an unknown one under its default.

***

### client?

> `optional` **client?**: `object`

#### external

> **external**: `string`[]

#### mode

> **mode**: `"esm"` \| `"iframe"`

#### slots

> **slots**: `string`[]

***

### contains

> **contains**: `string`[]

***

### cover?

> `optional` **cover?**: `string`

***

### declares

> **declares**: `Record`\<`string`, `"single"` \| `"list"` \| `"keyed"`\>

***

### description?

> `optional` **description?**: `string`

***

### dictation?

> `optional` **dictation?**: [`PluginDictationDecl`](PluginDictationDecl.md)

***

### google?

> `optional` **google?**: [`PluginGoogleDecl`](PluginGoogleDecl.md)

API 22 — the Google scopes `ctx.google` may ask for, and why. Requires `google:use`.

***

### homepage?

> `optional` **homepage?**: `string`

API 29 — the plugin's website, an `https://` address.

***

### http?

> `optional` **http?**: [`PluginHttpDecl`](PluginHttpDecl.md)

***

### icon?

> `optional` **icon?**: `string`

***

### id

> **id**: `string`

***

### keywords?

> `optional` **keywords?**: `string`[]

API 29 — one to ten search words, at most 32 characters each.

***

### kind

> **kind**: (`"widget"` \| `"page"` \| `"island"` \| `"overlay"` \| `"theme"` \| `"composer"` \| `"layout"` \| `"behavior"` \| `"provider"` \| `"dictation"` \| `"bundle"` \| `"team"`)[]

***

### label?

> `optional` **label?**: `string`

***

### license

> **license**: `object`

#### required

> **required**: `boolean`

***

### listens?

> `optional` **listens?**: `string`[]

API 22 — business events of other plugins listened to (`ctx.businessEvents.on`), full names `<plugin>:<name>@<version>`. Requires `events:listen`.

***

### mascot?

> `optional` **mascot?**: [`PluginMascotDecl`](PluginMascotDecl.md)

***

### migrations?

> `optional` **migrations?**: `string`

API 15 — folder of the package holding the migrations of `ctx.sql` (`NNN-name.sql`). Requires `storage:sql`.

***

### modifies

> **modifies**: `string`[]

***

### permissions

> **permissions**: [`PluginPermission`](PluginPermission.md)[]

***

### provider?

> `optional` **provider?**: `object`

#### backends?

> `optional` **backends?**: `unknown`[]

#### binaries

> **binaries**: `object`[]

#### credentialDirs

> **credentialDirs**: `string`[]

Folders of the home (relative, no `..`, never the user's own key stores) the provider's CLI keeps its
sign-in in. At most 16 for the whole plugin; more than 4 needs `apiVersion: 20`.

#### osCredentials

> **osCredentials**: `object`[]

***

### repository?

> `optional` **repository?**: `string`

API 29 — the plugin's source repository, an `https://` address (not npm's `{ type, url }` object).

***

### route?

> `optional` **route?**: `string`

***

### routes?

> `optional` **routes?**: `PluginRoutesDecl`

API 15 — routes reachable without a session, under the plugin prefix. Requires `http:public`.

***

### screenshots

> **screenshots**: `string`[]

***

### secrets?

> `optional` **secrets?**: [`PluginSecretDecl`](PluginSecretDecl.md)[]

***

### settings

> **settings**: [`PluginSetting`](PluginSetting.md)[]

***

### summary?

> `optional` **summary?**: `string`

API 29 — one sentence for the marketplace's cards and search results, at most 200 characters.

***

### support?

> `optional` **support?**: `string`

API 29 — where a user asks for help: an `https://` address or an e-mail address.

***

### team?

> `optional` **team?**: `object`

API 21 — `kind: team` only: the package file holding its `timon-agent-import` document.

#### manifest

> **manifest**: `string`

***

### title?

> `optional` **title?**: `string`

API 29 — long title of the plugin's page, one line of at most 100 characters; `label` stays the short name of cards.

***

### webhooks?

> `optional` **webhooks?**: [`PluginWebhookDecl`](PluginWebhookDecl.md)[]
