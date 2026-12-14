
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: RefreshedToken

> **RefreshedToken** = `object`

## Properties

### accessToken

> **accessToken**: `string`

***

### expiresAt

> **expiresAt**: `number`

Epoch milliseconds computed from `expires_in`.

***

### refreshToken?

> `optional` **refreshToken?**: `string`

Only present when the provider rotated the token.

***

### refreshTokenExpiresAt?

> `optional` **refreshTokenExpiresAt?**: `number`

Epoch milliseconds when the provider reports refresh-token expiry.
