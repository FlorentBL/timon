
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginPublicImageOptions

> **PluginPublicImageOptions** = `object`

Images from any public host, API 20 — host half. `ctx.fetchPublicImage`
(`http:public-images`, sensitive) needs no `pluginPolicy.http` entry: the
daemon makes a bare GET towards public addresses only and hands back the
bytes when they are an image, typed from the bytes. Errors carry a `code`.

## Properties

### maxBytes?

> `optional` **maxBytes?**: `number`

Largest body accepted, in bytes. Capped by the operator's `pluginPolicy.publicImages.maxBytes`.

***

### signal?

> `optional` **signal?**: `AbortSignal`

Cancels the fetch; the call then rejects with the signal's reason.

***

### svg?

> `optional` **svg?**: `boolean`

Accept an SVG document. Off by default: an SVG can carry scripts and
links, so a plugin that asks for one must sanitise it, or show it only
where scripts never run (an `<img>`), and never serve it from its own
routes as `image/svg+xml`.
