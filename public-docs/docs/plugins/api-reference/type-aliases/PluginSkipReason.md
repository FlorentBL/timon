
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginSkipReason

> **PluginSkipReason** = `"skipped:manifest"` \| `"skipped:api-version"` \| `"skipped:forbidden-inject"` \| `"skipped:import"` \| `"skipped:duplicate-id"` \| `"skipped:unsigned"` \| `"skipped:tampered"` \| `"skipped:unlicensed"` \| `"skipped:node-engine"` \| `"skipped:migration"` \| `"skipped:revoked"`

Why the daemon refused to run an installed plugin: the `reason` of a plugin
whose `state` is `skipped`.

- `manifest`, `api-version`, `forbidden-inject`: its manifest or its `inject` is refused;
- `import`: its host half cannot be read or throws while loading;
- `duplicate-id`: another installed package already uses its id;
- `unsigned`, `tampered`: no accepted signature, or files changed after signing;
- `unlicensed`: the licence does not cover it;
- `node-engine`: its `engines.node` excludes the Node Timon runs on;
- `migration`: its own database could not be brought to its version;
- `revoked` (API 38): the marketplace revoked it. It stays installed with its data, and never runs.
