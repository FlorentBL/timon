export type PluginRealtimeOptions = { ownerUserId: string };

export type PluginRealtime = {
  publish(topic: string, payload: unknown, options: PluginRealtimeOptions): void;
};
