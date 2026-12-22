/**
 * The plugin categories the daemon files plugins under, in the order the
 * screens list them. A copy of `orchestrator/src/plugins/categories.ts` (the
 * two packages are independent), held to it by a test: the daemon does the
 * filing, the app only names what it receives.
 */
export const PLUGIN_CATEGORIES = [
  'ai', 'communication', 'development', 'publishing', 'agents', 'voice', 'monitoring', 'appearance', 'other',
] as const;
export type PluginCategory = (typeof PLUGIN_CATEGORIES)[number];
