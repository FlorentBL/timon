
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: ProjectSettingsSectionOptions

> **ProjectSettingsSectionOptions** = `object`

The section of a project's panel a `project.settings` row goes in (client
API 25). Without one, the row sits under "Integrations"; a Timon older than
API 25 ignores it the same way.

## Properties

### after?

> `optional` **after?**: `string`

The product section it follows: `project`, `agents`, `work`, `usage`,
`git`, `services` or `integrations`. Absent or unknown: after them all.

***

### id

> **id**: `string`

The section's id (lowercase letters, digits, `.`, `_`, `-`; 40
characters at most). Rows of several plugins naming the same id share
one section; the first row's `label` titles it.

***

### label

> **label**: `string`

The section's title; pass your own translated text.
