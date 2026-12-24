/**
 * The plugin categories the interface knows, for the catalog and for the
 * plugins installed here. A manifest's `categories` stays a free slug
 * (`PRESENTATION_FIELDS`): the site may grow its list without a daemon
 * release, and whatever is not below is filed under `other`.
 *
 * Mirrored by the app (`app/src/lib/plugin-categories.ts`, the two packages
 * being independent), which holds the copy to this one with a test.
 */
export const KNOWN_PLUGIN_CATEGORIES = [
  'ai', 'communication', 'development', 'publishing', 'agents', 'voice', 'monitoring', 'appearance',
] as const;

export const OTHER_PLUGIN_CATEGORY = 'other';

export const PLUGIN_CATEGORIES = [...KNOWN_PLUGIN_CATEGORIES, OTHER_PLUGIN_CATEGORY] as const;
export type PluginCategory = (typeof PLUGIN_CATEGORIES)[number];

/** What a plugin written before `categories` says about itself through its kind. */
const KIND_CATEGORY: Readonly<Record<string, PluginCategory>> = Object.freeze({
  provider: 'ai',
  theme: 'appearance',
  dictation: 'voice',
});

function isKnown(slug: string): slug is (typeof KNOWN_PLUGIN_CATEGORIES)[number] {
  return (KNOWN_PLUGIN_CATEGORIES as readonly string[]).includes(slug);
}

/**
 * The categories a plugin is filed under, never empty. Declared slugs win; with
 * none, the `kinds` speak; else `other`.
 */
export function pluginCategories(declared: readonly string[] = [], kinds: readonly string[] = []): PluginCategory[] {
  const found = declared.length
    ? declared.map((slug) => (isKnown(slug) ? slug : OTHER_PLUGIN_CATEGORY))
    : kinds.flatMap((kind) => KIND_CATEGORY[kind] ?? []);
  return found.length ? [...new Set(found)] : [OTHER_PLUGIN_CATEGORY];
}
