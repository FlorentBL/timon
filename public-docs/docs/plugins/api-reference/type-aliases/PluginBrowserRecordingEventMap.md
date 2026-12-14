
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginBrowserRecordingEventMap

> **PluginBrowserRecordingEventMap** = `{ [K in PluginBrowserRecordingEventKind]: PluginBrowserRecordingEvent & { kind: K } }`

Recordings of the built-in browser, API 13 (`browser:recordings:read` /
`browser:recordings:write`, both sensitive): `ctx.browserRecordings`, inside
the owner's request only, and the `browser_recording_*` events.
