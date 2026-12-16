
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginGoogleEndpoint

> **PluginGoogleEndpoint** = `"v1"` \| `"v1self"`

Which path of Google's MCP server a call uses. `v1self` serves no tool that
needs the person's confirmation (no sending, no deletion); `v1` serves them
all, each sensitive one behind a confirmation Google asks for during the call.
