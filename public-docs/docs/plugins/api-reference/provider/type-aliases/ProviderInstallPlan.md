
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: ProviderInstallPlan

> **ProviderInstallPlan** = \{ `kind`: `"none"`; \} \| \{ `kind`: `"npm"`; `package`: `string`; \} \| \{ `kind`: `"script"`; `posix?`: `string`; `windows?`: `string`; \} \| \{ `kind`: `"package"`; `packages`: `Readonly`\<`Partial`\<`Record`\<[`PackageManagerName`](PackageManagerName.md), `string`\>\>\>; \}

How Timon installs the binary on one OS. `none` is an honest blank: grok
and hermes-acp have no installer anyone can name, and a command
invented for them would fail in the user's terminal for a reason WE made up.

## Union Members

### Type Literal

\{ `kind`: `"none"`; \}

***

### Type Literal

\{ `kind`: `"npm"`; `package`: `string`; \}

***

### Type Literal

\{ `kind`: `"script"`; `posix?`: `string`; `windows?`: `string`; \}

The vendor's standalone installer, as its documentation gives it.

***

### Type Literal

\{ `kind`: `"package"`; `packages`: `Readonly`\<`Partial`\<`Record`\<[`PackageManagerName`](PackageManagerName.md), `string`\>\>\>; \}
