
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginAutomationErrorCode

> **PluginAutomationErrorCode** = `"invalid"` \| `"not_found"` \| `"conflict"` \| `"forbidden"` \| `"quota"` \| `"unavailable"`

`invalid` (input), `not_found` (missing, or outside the caller's view),
`conflict` (name or slug taken), `forbidden` (visible but not this plugin's,
or a permission the plugin did not declare for what it asks), `quota`
(too many objects), `unavailable` (the module behind it is not running).
