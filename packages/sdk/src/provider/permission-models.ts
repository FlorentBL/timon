// Provider contract of `@timon-ai/sdk/provider` (MIT): the daemon's module of the same path, as
// types and the contract's constants. Functions and classes are declared, not implemented: their
// behaviour reaches a plugin through `ctx.provider.runtime`. A daemon test holds this copy equal to
// its original (`sdk-provider-mirror.test.ts`): change both together.
/**
 * The three ways a CLI can be made to respect Timon's permission policy
 * (`PermissionModel`), and what a dialect owes for each.
 *
 *   mcp-bridge — the CLI asks an injected MCP tool before every tool use that is
 *                not pre-approved: the dialect passes that tool's name
 *                (`CLAUDE_PERMISSION_PROMPT_TOOL`) and declares `timon_ask`.
 *                The answer is an Allow/Deny card and a classifier.
 *   sandbox    — nothing can be asked mid-turn; privileges are frozen at spawn.
 *                The dialect turns `permission_mode` into the CLI's own level
 *                (`sandboxLevelForPermissionMode` is the usual three).
 *   protocol   — the agent asks through its protocol (ACP
 *                `session/request_permission`); the session driver forwards it
 *                to `SessionHost.requestPermission`.
 */
/** Map our agent.permission_mode → a sandbox level, as Codex's `--sandbox` has
 *  them. Only three levels (read-only / workspace-write / danger-full-access),
 *  so this is a coarser knob than Claude's permission system. Any dialect whose
 *  permission model is `sandbox` can reuse it. */
export declare function sandboxLevelForPermissionMode(permissionMode: string | undefined): string;
/** What a dialect declaring `model` must be able to do — as sentences, for the
 *  registration check and the docs. `none` owes nothing: it is an admission. */
export const PERMISSION_MODEL_OBLIGATIONS: Readonly<Record<'mcp-bridge' | 'sandbox' | 'protocol' | 'none', string>> = {
  'mcp-bridge': 'pass the permission tool to the CLI at spawn and declare the `timon_ask` MCP server',
  sandbox: 'freeze the privileges at spawn from `permission_mode`; there is no card and no classifier',
  protocol: 'supply `openSession`: its driver forwards the agent\'s permission requests to `host.requestPermission`',
  none: 'nothing — the CLI runs everything unguarded, which the UI says plainly',
};
/**
 * The permission modes an agent may be given, as stored in its config (the
 * Claude names: `canonicalPermissionMode` turns a sandbox name into one of
 * these before it is written). What a provider lists in
 * `PermissionStrategy.supportedModes`.
 */
export const PERMISSION_MODES = ['plan', 'default', 'acceptEdits', 'auto', 'dontAsk', 'bypassPermissions'] as const;
export type PermissionMode = (typeof PERMISSION_MODES)[number];
/** Where every mode a provider does not support lands: the one that runs no tool. */
export declare const UNSUPPORTED_MODE_FALLBACK: PermissionMode;
/**
 * Where `auto` lands on a provider that does not list it but lists this one.
 * `auto` is the CLI's own judge (a classifier or a reviewing model that decides
 * every action and only sends up the doubtful ones): a provider whose CLI has
 * none leaves it out, and its agents keep editing the project without asking
 * instead of falling to read-only.
 */
export declare const AUTO_MODE_FALLBACK: PermissionMode;
/**
 * The mode an agent really runs in on a provider that declares the only modes
 * it can honour (`PermissionStrategy.supportedModes`).
 *
 * Fail-closed: a mode in the list (or the sandbox name of one) runs as itself;
 * `auto` the list leaves out runs in `acceptEdits` when the list has it
 * (`AUTO_MODE_FALLBACK`: no judge, but no agent sent to read-only for it);
 * any other mode — another one, a typo — runs in `plan`. An unset mode is the
 * product's default, `auto`, and resolves as `auto` would: an agent nobody gave
 * a mode keeps working when its provider declares its modes, instead of being
 * sent to read-only. A mode is never raised: a provider that cannot ask for an
 * approval does not turn `default` into `bypassPermissions`. No list = the
 * provider honours every mode, and `mode` is returned untouched.
 */
export declare function resolveSupportedPermissionMode(mode: string | null | undefined, supported: readonly string[] | null | undefined): string | undefined;
/**
 * A CLI whose own sandbox cannot run inside Timon's mission fence
 * (`PermissionStrategy.nestedSandbox`). Kernel sandboxes do not nest: bwrap
 * needs a mount namespace the fence's `no_new_privs` and Landlock domain
 * refuse (`bwrap: Failed to make / slave`), and Seatbelt refuses a second
 * profile (`sandbox_apply: Operation not permitted`). A fenced launch turns
 * the CLI's sandbox off as declared here, and the fence applies the level
 * that sandbox would have: under a read-only level, the mission's working
 * tree is read-only. An unfenced launch is left exactly as the provider built it.
 */
export type NestedSandboxDeclaration = {
    /**
     * The option of the launch that names the CLI's sandbox level (`--sandbox`,
     * as `--sandbox <level>` or `--sandbox=<level>`), the value that turns the
     * sandbox off, and the levels under which the CLI writes nothing.
     */
    readonly level?: {
        readonly flag: string;
        readonly off: string;
        readonly readOnly?: readonly string[];
    };
    /** Arguments put in front of a fenced launch's own, that keep the CLI's sandbox off whatever its settings say. */
    readonly offArgs?: readonly string[];
};
/** Why `value` cannot be a `nestedSandbox` declaration, as sentences for its author; `[]` when it can. */
export declare function nestedSandboxProblems(value: unknown, where?: string): string[];
export type FencedArgs = {
    readonly args: string[];
    /** The CLI's sandbox would have written nothing: the fence keeps the working tree read-only. */
    readonly readOnly: boolean;
    /** The declared level option is not in the launch: nothing was replaced. */
    readonly levelMissing: boolean;
};
/**
 * An option of `offArgs` whose value is a JSON object, which the launch also
 * passes as a JSON object (claude's `--settings`: the write guard's hook),
 * is folded into the launch's own value instead of being passed
 * twice: a CLI reads one value per option, and the second would silently drop
 * the first. The declaration's keys win, one level deep. Anything else is
 * left as it was. Pure.
 */
export declare function mergeJsonOptions(offArgs: readonly string[], args: readonly string[]): {
    offArgs: string[];
    launch: string[];
};
/**
 * The arguments of a launch the fence wraps, with the CLI's own sandbox turned
 * off as `declaration` says. Every occurrence of the level option is replaced,
 * and the most restrictive one decides: a single read-only level keeps the
 * working tree read-only. Pure.
 */
export declare function argsUnderFence(args: readonly string[], declaration: NestedSandboxDeclaration | undefined): FencedArgs;
