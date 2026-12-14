
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginBrowserAnnotationEventKind

> **PluginBrowserAnnotationEventKind** = `"browser_annotation_created"` \| `"browser_annotation_updated"` \| `"browser_annotation_sent"` \| `"browser_annotation_resolved"` \| `"browser_annotation_dismissed"` \| `"browser_annotation_purged"`

Annotations of the built-in browser, API 13 (`browser:annotations:read` /
`browser:annotations:write`, both sensitive): `ctx.browserAnnotations`, inside
the owner's request only, and the `browser_annotation_*` events.
