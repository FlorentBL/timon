
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: BackendName

> **BackendName** = `string`

Name of an LLM backend. Deliberately open (`string`): the source of truth
is the REGISTRY in `./index.js`, not the type system. Adding a backend
= adding a registry entry, without touching any union or any comparison
site. To validate a value coming from the outside (API, config JSON, DB
column), use `isBackendName()` exported by `./index.js`.
