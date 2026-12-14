// Generated from packages/sdk/src/contract/realtime.ts by packages/sdk/scripts/gen-daemon-contract.mjs: do not edit.
export type PluginRealtimeOptions = {
    ownerUserId: string;
};
export type PluginRealtime = {
    publish(topic: string, payload: unknown, options: PluginRealtimeOptions): void;
};
