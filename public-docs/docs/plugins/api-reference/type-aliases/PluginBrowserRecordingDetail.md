
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginBrowserRecordingDetail

> **PluginBrowserRecordingDetail** = `object`

Recordings of the built-in browser, API 13 (`browser:recordings:read` /
`browser:recordings:write`, both sensitive): `ctx.browserRecordings`, inside
the owner's request only, and the `browser_recording_*` events.

## Properties

### recording

> **recording**: [`PluginBrowserRecording`](PluginBrowserRecording.md)

***

### steps

> **steps**: [`PluginBrowserRecordingStep`](PluginBrowserRecordingStep.md)[] \| `null`
