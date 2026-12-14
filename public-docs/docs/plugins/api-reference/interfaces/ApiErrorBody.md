
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Interface: ApiErrorBody

A route error the webview translates: `res.status(404).json(apiError('not_found', 'not found'))` (client API 15).

## Properties

### code

> **code**: `string`

Stable snake_case name: renaming it loses its translations.

***

### error

> **error**: `string`

The English message, unchanged for every reader that predates `code`.

***

### params?

> `optional` **params?**: `Readonly`\<`Record`\<`string`, `string` \| `number`\>\>

Present only when the message has values to interpolate.
