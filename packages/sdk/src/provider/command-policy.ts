// Provider contract of `@timon-ai/sdk/provider` (MIT): the daemon's module of the same path, as
// types and the contract's constants. Functions and classes are declared, not implemented: their
// behaviour reaches a plugin through `ctx.provider.runtime`. A daemon test holds this copy equal to
// its original (`sdk-provider-mirror.test.ts`): change both together.
/**
 * What a mission's agent may NOT run, and which of Timon's own CLI commands it
 * needs, as data a provider turns into its CLI's rule syntax
 * (`ctx.provider.mcp().commandPolicy`).
 *
 * These are decisions of the PRODUCT, not of a provider:
 * a mission runs UNDER the orchestrator, so restarting it kills its own mission;
 * the frozen archive of the ancestor must not be started again. A provider
 * written as a plugin must enforce them as the product's own do, and must not
 * have to know why. grok writes them as `Bash(rm -rf /*)`, copilot as
 * `shell(rm -rf /)`: each keeps its syntax and reads the content from here.
 *
 * A `*` ending a command matches any continuation of it.
 */
export declare const COMMAND_POLICY: Readonly<{
    /** Programs refused whatever their arguments: privilege and machine-level operations. */
    denyPrograms: readonly string[];
    /** Command lines refused. */
    denyCommands: readonly string[];
    /** `timon <command>` refused: the service, an approved update and the web app all restart under the mission. */
    denyTimonCommands: readonly string[];
    /**
     * The Timon CLI commands a mission needs, as `<command> <subcommand>` after `timon`.
     * Named one by one because `timon:*` also covers the CLI's host operations
     * (`service install|uninstall`, `update approve`, `plugin add`, `auth`, `secret`,
     * `user`, `backup`, `import`…), which a mission never runs and some of which kill it.
     */
    timonCliCommands: readonly string[];
}>;
