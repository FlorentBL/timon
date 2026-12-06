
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
