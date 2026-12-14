
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: ProviderHostSignInDeclaration

> **ProviderHostSignInDeclaration** = `object`

The host's own sign-in of the backend (the profile without an account), kept by Timon in a
folder of its own instead of the CLI's default one. It is signed in with `login`, like an
account, and the base profile's launches then carry it as their `account` (`account.of`).

## Properties

### token?

> `readonly` `optional` **token?**: [`ProviderTokenDriver`](ProviderTokenDriver.md)

A long-lived token for the host's launches, minted in the app.
