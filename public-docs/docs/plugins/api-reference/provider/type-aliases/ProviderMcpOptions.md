
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: ProviderMcpOptions

> **ProviderMcpOptions** = `object`

## Properties

### compactCatalog?

> `readonly` `optional` **compactCatalog?**: `boolean`

The CLI declares only a byte budget of MCP tool schemas to its model and leaves the rest unreachable: Timon's
own servers (`timon`, forms, browser, Chrome) then list every tool under its name with a short
description and a pared-down schema. What the tools do does not change. Default: the full catalogue.

***

### permissionPrompt?

> `readonly` `optional` **permissionPrompt?**: `boolean`

The CLI sends the tool uses it does not pre-allow to Timon's permission tool
(`--permission-prompt-tool`, the `mcp-bridge` model): the forms server then
lists `request`, and `permissionTool` is set. Default: forms only, which is
what a sandboxed or protocol-driven CLI needs.

***

### toolset?

> `readonly` `optional` **toolset?**: `"full"` \| `"core"`

`core`: the model's context window is small, so Timon's own `timon` server lists only the tools a mission of
this kind usually needs (a Kanban task's, or a conversation's) and the rest stays reachable on demand. What
the tools do and the permission rules, by real tool name, do not change. Default `full`: every tool listed.
