/**
 * The three spaces of the Plugins area and who may see each. The checks are
 * those of the two pages it brings together: the Plugins entry, and the tabs
 * of the former Capabilities page, each with its own zone and permission.
 */
import { isNavSurfaceAllowed, isZoneVisible, type Capabilities } from './capabilities';
import { spaceOfPath } from './plugins-routes';

export const AREA_SPACES = ['plugins', 'connectors', 'skills'] as const;
export type AreaSpace = (typeof AREA_SPACES)[number];

/** A zone a layout may hide; the Plugins entry never had one. */
const SPACE_ZONE: Readonly<Record<AreaSpace, string | null>> = {
  plugins: null,
  connectors: 'nav.mcp',
  skills: 'nav.skills',
};

/** The permission alone: what a deep link to the space asks for, hidden zone or not. */
export function spaceGranted(caps: Capabilities | null, space: AreaSpace): boolean {
  if (space === 'plugins') return isNavSurfaceAllowed(caps, '/plugins', '@timon/plugins');
  // The permission catalogue still names the two pages these spaces replace.
  return isNavSurfaceAllowed(caps, space === 'connectors' ? '/mcp' : '/skills');
}

/** Permission and zone: what the menu and the switch offer. */
export function spaceOffered(caps: Capabilities | null, space: AreaSpace): boolean {
  const zone = SPACE_ZONE[space];
  return (!zone || isZoneVisible(caps, zone)) && spaceGranted(caps, space);
}

export function offeredSpaces(caps: Capabilities | null): AreaSpace[] {
  return AREA_SPACES.filter((space) => spaceOffered(caps, space));
}

/** The home of each space, and the space every path under `/plugins` belongs to. */
const HOMES: Readonly<Record<string, AreaSpace>> = {
  '/plugins': 'plugins',
  '/plugins/connectors': 'connectors',
  '/plugins/skills': 'skills',
};

/**
 * The page gate of the area, `null` outside it. A path is open to whoever holds
 * its space; a space's home to whoever holds any, the area then leading them to
 * theirs.
 */
export function isAreaRouteAllowed(caps: Capabilities | null, pathname: string): boolean | null {
  if (pathname !== '/plugins' && !pathname.startsWith('/plugins/')) return null;
  if (spaceGranted(caps, spaceOfPath(pathname))) return true;
  return Object.hasOwn(HOMES, pathname) && AREA_SPACES.some((space) => spaceGranted(caps, space));
}
