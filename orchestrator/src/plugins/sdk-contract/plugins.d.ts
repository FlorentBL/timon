// Generated from packages/sdk/src/contract/plugins.ts by packages/sdk/scripts/gen-daemon-contract.mjs: do not edit.
export type PluginInfo = {
    id: string;
    /** Empty for a bundled module. */
    version: string;
    source: 'bundled' | 'third-party';
    /** `core` modules cannot be switched off; `null` for a third-party plugin. */
    tier: string | null;
    /** Bundled only: what the configuration asks for. */
    wanted: boolean | 'auto' | null;
    kind: string[];
    label: string | null;
    description: string | null;
    author: string | null;
    /** Third-party only: Ed25519 admission. */
    signed: boolean | null;
    /** Shipped with the product: can be disabled, never uninstalled. */
    builtin: boolean;
    /** What the daemon does with it right now. */
    state: string;
    /** Why it is not running, when it is not: a {@link PluginSkipReason} when `state` is `skipped`. */
    reason: string | null;
    route: string | null;
};
/**
 * Why the daemon refused to run an installed plugin: the `reason` of a plugin
 * whose `state` is `skipped`.
 *
 * - `manifest`, `api-version`, `forbidden-inject`: its manifest or its `inject` is refused;
 * - `import`: its host half cannot be read or throws while loading;
 * - `duplicate-id`: another installed package already uses its id;
 * - `unsigned`, `tampered`: no accepted signature, or files changed after signing;
 * - `unlicensed`: the licence does not cover it;
 * - `node-engine`: its `engines.node` excludes the Node Timon runs on;
 * - `migration`: its own database could not be brought to its version;
 * - `revoked` (API 38): the marketplace revoked it. It stays installed with its data, and never runs.
 */
export type PluginSkipReason = 'skipped:manifest' | 'skipped:api-version' | 'skipped:forbidden-inject' | 'skipped:import' | 'skipped:duplicate-id' | 'skipped:unsigned' | 'skipped:tampered' | 'skipped:unlicensed' | 'skipped:node-engine' | 'skipped:migration' | 'skipped:revoked';
