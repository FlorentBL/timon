/**
 * Where a plugin shows up in Timon, read from its manifest alone (slots, route
 * and kind): the lines of "Where it appears" and the zones of its schematic.
 * A slot this version does not know is left out, never guessed.
 */

/** The areas of the schematic of Timon. */
export const ZONES = ['nav', 'wl', 'wl2', 'page', 'comp', 'isl', 'set', 'ov'] as const;
export type Zone = (typeof ZONES)[number];

/** In the order the lines are listed. */
const PLACE_ZONES = {
  everywhere: ZONES,
  page: ['page', 'nav'],
  nav: ['nav'],
  widget: ['wl', 'wl2'],
  island: ['isl'],
  conversation: ['page'],
  composer: ['comp'],
  model: ['comp'],
  overlay: ['ov'],
  notices: ['ov'],
  kanban: ['page'],
  agents: ['page'],
  projects: ['page'],
  plugins: ['page'],
  apps: ['page'],
  dialogs: ['page'],
  settings: ['set'],
  providers: ['set'],
} as const satisfies Record<string, readonly Zone[]>;

export type PlaceId = keyof typeof PLACE_ZONES;

export type Place = { id: PlaceId; zones: readonly Zone[] };

const SLOTS: Readonly<Record<string, PlaceId>> = {
  root: 'everywhere',
  theme: 'everywhere',
  page: 'page',
  'page.toc': 'page',
  'nav.item': 'nav',
  'nav.section': 'nav',
  'cockpit.widget': 'widget',
  'island.content': 'island',
  overlay: 'overlay',
  notices: 'notices',
  'notices.card': 'notices',
  'updates.banner': 'notices',
  'updates.dialog': 'notices',
  'model.picker': 'model',
  'dictation.engine': 'composer',
  'apps.card': 'apps',
  'confirm.dialog': 'dialogs',
  'directory.picker': 'dialogs',
  'task.form': 'kanban',
  'todo.form': 'kanban',
  'mission.share': 'conversation',
  'mascot.parts': 'agents',
  'agentimport.source': 'agents',
  'providers.cli': 'providers',
  'providers.row': 'providers',
};

/** Families of slots that share a screen. */
const FAMILIES: ReadonlyArray<readonly [prefix: string, place: PlaceId]> = [
  ['settings.', 'settings'],
  ['chat.', 'conversation'],
  ['kanban.', 'kanban'],
  ['forge.', 'kanban'],
  ['agent.', 'agents'],
  ['agents.', 'agents'],
  ['project.', 'projects'],
  ['marketplace.', 'plugins'],
  ['plugins.', 'plugins'],
];

/** A kind that says where it shows without any slot. */
const KINDS: Readonly<Record<string, PlaceId>> = {
  theme: 'everywhere',
  provider: 'model',
  dictation: 'composer',
};

function placeOfSlot(slot: string): PlaceId | null {
  return SLOTS[slot] ?? FAMILIES.find(([prefix]) => slot.startsWith(prefix))?.[1] ?? null;
}

export function pluginPlaces(manifest: {
  kinds: readonly string[];
  slots: readonly string[];
  route: string | null;
}): Place[] {
  const found = new Set<PlaceId>();
  for (const slot of manifest.slots) {
    const place = placeOfSlot(slot);
    if (place) found.add(place);
  }
  if (manifest.route) found.add('page');
  for (const kind of manifest.kinds) {
    const place = KINDS[kind];
    if (place) found.add(place);
  }
  return (Object.keys(PLACE_ZONES) as PlaceId[])
    .filter((id) => found.has(id))
    .map((id) => ({ id, zones: PLACE_ZONES[id] }));
}
