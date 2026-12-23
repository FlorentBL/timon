/**
 * What Discover shows, and by which rule. The catalog's index designates no
 * plugin to put forward, so nothing here is picked by hand: every section is a
 * plain rule over what the catalog says, and an empty one is not shown.
 */
import { catalogMediaProxyUrl } from './marketplace';
import { directoryViews, sortViews, type PluginView } from './plugin-view';

const FEATURED = 3;
const SUBSCRIPTIONS = 10;
const POPULAR = 6;
const COMMUNITY = 4;

/** A plugin of the catalog that can be had, or already is, on this machine. */
function offered(view: PluginView): boolean {
  return view.entry !== null && view.state !== 'refused' && view.state !== 'blocked';
}

/** A screenshot the daemon serves, from the catalog's page or from the installed package. */
export function screenshotOf(view: PluginView): string | null {
  return catalogMediaProxyUrl(view.entry?.screenshots?.[0] ?? null) ?? view.card.screenshots[0] ?? view.card.coverUrl ?? null;
}

/**
 * Put forward: the official plugins that have a screenshot, then the most
 * installed. A plugin with neither has no reason to be there. The providers
 * have a section of their own.
 */
export function featuredViews(views: readonly PluginView[]): PluginView[] {
  const shown = (view: PluginView): number => (view.trust === 'official' && screenshotOf(view) !== null ? 1 : 0);
  const candidates = directoryViews(views).filter((view) =>
    offered(view) && view.category !== 'ai' && (shown(view) === 1 || view.installs !== null));
  return sortViews(candidates, 'installs').sort((a, b) => shown(b) - shown(a)).slice(0, FEATURED);
}

/** The AI providers: what is here first, then the most installed. */
export function subscriptionViews(views: readonly PluginView[]): PluginView[] {
  const here = (view: PluginView): number => (view.installed ? 1 : 0);
  return sortViews(directoryViews(views).filter((view) => view.category === 'ai'), 'installs')
    .sort((a, b) => here(b) - here(a))
    .slice(0, SUBSCRIPTIONS);
}

/** Not installed yet, by installs; a plugin whose count is unknown cannot be ranked. */
export function popularViews(views: readonly PluginView[], featured: readonly PluginView[]): PluginView[] {
  const above = new Set(featured.map((view) => view.id));
  return sortViews(directoryViews(views).filter((view) =>
    offered(view) && view.state === 'available' && view.category !== 'ai' && view.installs !== null && !above.has(view.id)), 'installs')
    .slice(0, POPULAR);
}

export function communityViews(views: readonly PluginView[], featured: readonly PluginView[]): PluginView[] {
  const above = new Set(featured.map((view) => view.id));
  return sortViews(directoryViews(views).filter((view) => offered(view) && view.trust === 'community' && !above.has(view.id)), 'installs')
    .slice(0, COMMUNITY);
}

/**
 * The suggestions under the search, each a wish and the words it searches.
 * The catalog's words are English, so are the ones searched; the label is the
 * reader's. One that finds nothing is not offered.
 */
export const SUGGESTIONS = [
  { key: 'mail', query: 'mail' },
  { key: 'post', query: 'post' },
  { key: 'phone', query: 'phone' },
  { key: 'dictate', query: 'dictation' },
  { key: 'quota', query: 'quota' },
  { key: 'theme', query: 'theme light' },
] as const;
