
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginPresentation

> **PluginPresentation** = `Pick`\<[`PluginManifest`](PluginManifest.md), `"label"` \| `"title"` \| `"summary"` \| `"description"` \| `"author"` \| `"cover"` \| `"icon"` \| `"screenshots"` \| `"categories"` \| `"keywords"` \| `"homepage"` \| `"repository"` \| `"support"` \| `"palette"`\>

API 38 — what the marketplace and a plugin's page show about it, read from its
manifest: names, texts, pictures, colours and links. Files (`cover`, `icon`,
`screenshots`) are paths inside the package, never URLs. The price is never
part of it.
