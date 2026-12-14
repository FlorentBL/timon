
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: ProviderNpmNative

> **ProviderNpmNative** = `object`

Where an npm launcher's native build sits, and what the launcher gives it. The swap happens only when
the resolved binary is a Node script (or, on Windows, the npm shim of one) inside
`node_modules/<package>`, and the native file exists there, is executable and is not a folder a mission
writes; otherwise the launcher runs as before.

## Properties

### env?

> `readonly` `optional` **env?**: `Readonly`\<`Record`\<`string`, `string`\>\>

Variables the launcher sets for the build (`CODEX_MANAGED_BY_NPM: '1'`): upper-case names, plain
values, or `${packageRoot}` for the real folder of `package`. At most 8; the loader, the PATH, the
home and Timon's own variables are refused.

***

### executable

> `readonly` **executable**: `Readonly`\<`Partial`\<`Record`\<[`NpmNativeTarget`](NpmNativeTarget.md), readonly `string`[]\>\>\>

Per target, the native executable's path inside the package that carries it, one plain segment each. A target not listed keeps the launcher.

***

### extraPath?

> `readonly` `optional` **extraPath?**: readonly `string`[]

A folder the launcher puts first on the build's PATH (the tools it bundles), relative to the native
executable's folder, one segment each, `..` allowed (`['..', 'codex-path']`). It must stay inside
the package that carries the build; a folder that does not exist is skipped.

***

### package

> `readonly` **package**: `string`

The npm package whose `bin` is the launcher (`@openai/codex`).

***

### platformPackage?

> `readonly` `optional` **platformPackage?**: `string`

The package that carries the native build of one target, installed as an optional dependency of
`package` (nested in its `node_modules`, or beside it): `${target}` stands for the key of `executable`
(`@openai/codex-${target}`). Absent, or not installed: the build is looked for in `package` itself.
