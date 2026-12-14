// Generated from packages/sdk/src/contract/origin.ts by packages/sdk/scripts/gen-daemon-contract.mjs: do not edit.
/** Who caused a write, as the events a plugin receives carry it. */
export type WriteOrigin = Readonly<{
    kind: 'user' | 'agent' | 'plugin' | 'system';
    /** User id, agent name or plugin id; `null` for the daemon itself. */
    id: string | null;
}>;
/** Who wrote a project: `user` (account id), `agent` (name), `plugin` (id), `system`. */
export type ProjectEventOrigin = Readonly<{
    kind: 'user' | 'agent' | 'plugin' | 'system';
    id: string | null;
}>;
