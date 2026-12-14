// Provider contract of `@timon-ai/sdk/provider` (MIT): the daemon's module of the same path, as
// types and the contract's constants. Functions and classes are declared, not implemented: their
// behaviour reaches a plugin through `ctx.provider.runtime`. A daemon test holds this copy equal to
// its original (`sdk-provider-mirror.test.ts`): change both together.
export declare function mcpScriptPaths(root: string, overrides?: {
    timon?: string;
    forms?: string;
}): {
    timon: string;
    forms: string;
};
