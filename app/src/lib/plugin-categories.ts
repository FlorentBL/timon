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

/** Hue of a category's tile, in OKLCH degrees; lightness and chroma come from the theme's side. */
export const CATEGORY_HUES: Record<PluginCategory, number> = {
  ai: 300,
  communication: 230,
  development: 165,
  publishing: 40,
  agents: 350,
  voice: 195,
  monitoring: 95,
  appearance: 15,
  other: 270,
};

export function isPluginCategory(value: string): value is PluginCategory {
  return (PLUGIN_CATEGORIES as readonly string[]).includes(value);
}

const KIND_CATEGORIES: Record<string, PluginCategory> = {
  provider: 'ai',
  theme: 'appearance',
  dictation: 'voice',
};

/**
 * The category the daemon filed it under. An older daemon sends none: the kind
 * speaks then, as the daemon would.
 */
export function categoryOf(categories: readonly string[] | undefined, kinds: readonly string[] = []): PluginCategory {
  const named = categories?.find(isPluginCategory);
  if (named) return named;
  for (const kind of kinds) {
    const category = KIND_CATEGORIES[kind];
    if (category) return category;
  }
  return 'other';
}
