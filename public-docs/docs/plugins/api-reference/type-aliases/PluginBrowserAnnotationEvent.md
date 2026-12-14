
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginBrowserAnnotationEvent

> **PluginBrowserAnnotationEvent** = `Readonly`\<\{ `annotation`: [`PluginBrowserAnnotation`](PluginBrowserAnnotation.md); `annotationId`: `string`; `kind`: [`PluginBrowserAnnotationEventKind`](PluginBrowserAnnotationEventKind.md); `origin`: `ProjectEventOrigin`; `profileId`: `string`; `reason?`: `string`; \}\>

Annotations of the built-in browser, API 13 (`browser:annotations:read` /
`browser:annotations:write`, both sensitive): `ctx.browserAnnotations`, inside
the owner's request only, and the `browser_annotation_*` events.
