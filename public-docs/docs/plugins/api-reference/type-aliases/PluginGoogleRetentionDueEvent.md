
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginGoogleRetentionDueEvent

> **PluginGoogleRetentionDueEvent** = `Readonly`\<\{ `account`: `string`; `cutoff`: `number`; `kind`: `"google.retention.due"`; \}\>

Daily: drop what this plugin derived from the account's Google data before `cutoff` (ms).
