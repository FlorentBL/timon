// Provider contract of `@timon-ai/sdk/provider` (MIT): the daemon's module of the same path, as
// types and the contract's constants. Functions and classes are declared, not implemented: their
// behaviour reaches a plugin through `ctx.provider.runtime`. A daemon test holds this copy equal to
// its original (`sdk-provider-mirror.test.ts`): change both together.
/**
 * What to tell a user whose ACP agent wants a sign-in.
 *
 * `initialize` lists the agent's `authMethods` and `session/new` answers
 * `auth_required` (-32000) until one is done — but a method is a name, not a
 * command, and TIMON cannot run a login for the user (opencode's is a browser
 * flow, Hermes' a terminal wizard). So the message names the step the agent's
 * OWN CLI offers. The commands are data the agent's provider declares, by the
 * method ids it observed; an agent that declared none keeps the generic message
 * built from the method names alone.
 */
/**
 * What an agent's provider writes for a sign-in (`AcpAgentSpec.signIn`): the
 * command its own CLI offers, by the method ids it announces, and one for when
 * none of them is known.
 */
export type AcpSignIn = {
    /** By `authMethods[].id`, the most precise reading. */
    readonly byMethod?: Readonly<Record<string, string>>;
    /** When none of the announced ids is known. */
    readonly fallback: string;
    /**
     * Said instead of the other two when the launch ran inside a fence that refuses Unix sockets
     * (`BuildSpawnOpts.unixSocketsDenied`): a sign-in the agent keeps behind one (a keychain over
     * D-Bus) is then out of its reach, and signing in again would not help. Absent = the same words.
     */
    readonly socketsDenied?: string;
};
/**
 * The instruction that answers an `auth_required`, or null for an agent whose
 * provider declared none. `methods` is the raw `authMethods` of `initialize`;
 * nothing the agent wrote is echoed back — only ids are compared.
 */
export declare function signInAdvice(signIn: AcpSignIn | undefined, methods: unknown): string | null;
/**
 * How a method signs in, as ACP describes it: `agent` (the default) is a step the
 * agent runs itself when a client calls `authenticate`; `terminal` is a command
 * the user runs in a terminal; `env_var` reads credentials from variables.
 */
export type AcpAuthMethodKind = 'agent' | 'terminal' | 'env_var';
export type AcpAuthMethodInfo = {
    readonly id: string;
    readonly name: string;
    readonly description: string | null;
    readonly kind: AcpAuthMethodKind;
    /** Paid per token rather than through a subscription (`isBilledPerToken`): Timon never picks it. */
    readonly billedPerToken: boolean;
    /** For a terminal sign-in, what to run (`program: null` is the agent's own program, with `args`); null when its command was unusable. */
    readonly terminal: {
        readonly program: string | null;
        readonly args: readonly string[];
    } | null;
};
export declare const COMMAND_WORD_RE: RegExp;
export declare function isBilledPerToken(method: {
    id: string;
    name: string;
    kind: AcpAuthMethodKind;
    vars?: readonly string[];
}): boolean;
/** The `authMethods` of `initialize`, read defensively: an entry that is not a method is skipped. */
export declare function readAuthMethods(raw: unknown): AcpAuthMethodInfo[];
/** The method to suggest: a terminal command first, then the agent's own step — never one billed per token. */
export declare function recommendedAuthMethod(methods: readonly AcpAuthMethodInfo[]): AcpAuthMethodInfo | null;
