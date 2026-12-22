/**
 * The categories of the Plugins area: eight fixed slugs and `others`, the
 * same table as the catalog's. A plugin that names none is placed by its kind.
 */
export const PLUGIN_CATEGORIES = [
  'ai', 'communication', 'development', 'publishing', 'agents', 'voice', 'monitoring', 'appearance', 'others',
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
  others: 270,
};

export function isPluginCategory(value: string): value is PluginCategory {
  return (PLUGIN_CATEGORIES as readonly string[]).includes(value);
}

const KIND_CATEGORIES: Record<string, PluginCategory> = {
  provider: 'ai',
  theme: 'appearance',
  dictation: 'voice',
  team: 'agents',
};

/** The first category it names that this Timon knows, else what its kind says, else `others`. */
export function categoryOf(categories: readonly string[] | undefined, kinds: readonly string[] = []): PluginCategory {
  const named = categories?.find(isPluginCategory);
  if (named) return named;
  for (const kind of kinds) {
    const category = KIND_CATEGORIES[kind];
    if (category) return category;
  }
  return 'others';
}
