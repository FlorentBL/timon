// Generated from packages/sdk/src/contract/modules.ts by packages/sdk/scripts/gen-daemon-contract.mjs: do not edit.
export type PluginModuleInfo = {
    id: string;
    /** `core` modules cannot be switched off. */
    tier: string;
    /** What the daemon does right now, licence and host capabilities included. */
    active: boolean;
    /** Why it is not active, when it is not. */
    reason: string | null;
    /** Host capabilities it needs and the machine lacks. */
    missing: string[];
    /** What the configuration asks for. */
    wanted: boolean | 'auto';
};
