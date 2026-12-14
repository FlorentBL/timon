
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginUiDocumentInput

> **PluginUiDocumentInput** = `object`

## Properties

### bridge?

> `optional` **bridge?**: `"timon"` \| `"raw"`

`timon` (default) injects the MCP Apps bootstrap; `raw` serves the document as is, for an app with its own SDK.

***

### expectsReply?

> `optional` **expectsReply?**: `boolean`

The card waits for the owner's answer; it comes back as `ui_document_resolved` (this plugin's own, with its `reply`).

***

### height?

> `optional` **height?**: `number`

Initial height in pixels, 80–2000.

***

### html

> **html**: `string`

The whole document, ≤ 512 KiB of UTF-8.

***

### missionId

> **missionId**: `string`

***

### ref?

> `optional` **ref?**: `object`

External reference, unique per plugin (`findByRef`).

#### provider

> **provider**: `string`

#### ref

> **ref**: `string`

***

### title

> **title**: `string`

One line, ≤ 120 characters, shown as text.
