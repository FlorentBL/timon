
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginPublicImage

> **PluginPublicImage** = `Readonly`\<\{ `body`: `Uint8Array`; `contentType`: [`PluginPublicImageType`](PluginPublicImageType.md); `finalUrl`: `string`; \}\>

Images from any public host, API 20 — host half. `ctx.fetchPublicImage`
(`http:public-images`, sensitive) needs no `pluginPolicy.http` entry: the
daemon makes a bare GET towards public addresses only and hands back the
bytes when they are an image, typed from the bytes. Errors carry a `code`.
