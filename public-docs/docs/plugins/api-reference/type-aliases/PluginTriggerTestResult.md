
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginTriggerTestResult

> **PluginTriggerTestResult** = \{ `reason`: `"filter"`; `status`: `"ignored"`; \} \| \{ `outcomes`: `ActionOutcome`[]; `status`: `"dry_run"`; \} \| \{ `outcomes`: `ActionOutcome`[]; `status`: `"error"` \| `"received"`; \}

Retiring the hand-made triggers a plugin supersedes, API 6
(`ctx.triggers`, permission `triggers:disable`): list, disable, nothing else.
API 10 adds `triggers:read` / `triggers:write` / `triggers:execute`: `get`,
`create`, `remove` and `test` on the triggers the plugin owns.
