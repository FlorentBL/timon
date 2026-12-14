
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginBrowserRecordingEventKind

> **PluginBrowserRecordingEventKind** = `"browser_recording_started"` \| `"browser_recording_stopped"` \| `"browser_recording_reviewed"` \| `"browser_recording_learned"` \| `"browser_recording_purged"`

Recordings of the built-in browser, API 13 (`browser:recordings:read` /
`browser:recordings:write`, both sensitive): `ctx.browserRecordings`, inside
the owner's request only, and the `browser_recording_*` events.
