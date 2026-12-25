/**
 * Plugin updates from the catalog, the pure half (CDC §6.5, F-UPD-1, F-UPD-2,
 * F-UPD-5): which installed plugin has a newer version on the signed index,
 * whether this daemon can run it, and what that version asks for that the
 * installed one did not.
 *
 * - Only a plugin the marketplace signed is compared: a package installed
 *   from a file or a folder is not the catalog's to update (F-UPD-7), even
 *   when it carries an id the catalog lists.
 * - A version the daemon cannot run is never offered: a plugin API newer than
 *   this daemon's, or an `engines.node` that excludes its Node. The newest such
 *   version is still reported, so the card can say what it needs.
 * - A yanked or revoked version is never offered either.
 * - The surface compared is what a person consents to: permissions, network
 *   hosts, programs, secrets, the slots that take the whole screen, public
 *   routes and incoming webhooks. A version that ADDS any of them needs a new
 *   consent; one that only removes or keeps them does not.
 *
 * Pure: no file, no network, no clock.
 */
import type { PluginManifest } from '../manifest.js';
import { nodeRangeSatisfied } from '../node-engine.js';
import type { RevocationSubject, RevocationVerdict } from './revocation.js';
import { subjectOfIndexVersion } from './revocation.js';
import { isMarketplaceVersion, type CatalogIndexPayload, type IndexPlugin, type IndexVersion, type MarketplaceChannel } from './contract.js';

// ---------------------------------------------------------------------------
// Versions
// ---------------------------------------------------------------------------

type Parsed = { core: [number, number, number]; beta: number | null };

function parse(version: string): Parsed | null {
  if (!isMarketplaceVersion(version)) return null;
  const [core, pre] = version.split('-beta.');
  const parts = (core ?? '').split('.').map(Number);
  if (parts.length !== 3 || parts.some((part) => !Number.isSafeInteger(part))) return null;
  return { core: [parts[0] as number, parts[1] as number, parts[2] as number], beta: pre === undefined ? null : Number(pre) };
}

/**
 * Semver order on the marketplace grammar (`x.y.z`, `x.y.z-beta.N`): a beta
 * comes before its release. `null` when either side is not of that grammar —
 * a version the catalog cannot have published is never "older" than one it did.
 */
export function compareMarketplaceVersions(a: string, b: string): number | null {
  const left = parse(a);
  const right = parse(b);
  if (!left || !right) return null;
  for (let i = 0; i < 3; i += 1) {
    const diff = (left.core[i] as number) - (right.core[i] as number);
    if (diff !== 0) return Math.sign(diff);
  }
  if (left.beta === right.beta) return 0;
  if (left.beta === null) return 1;
  if (right.beta === null) return -1;
  return Math.sign(left.beta - right.beta);
}

// ---------------------------------------------------------------------------
// What a version asks for
// ---------------------------------------------------------------------------

/** The slots that take over the whole screen: a plugin gaining one changes what the person sees everywhere. */
export const SENSITIVE_SLOTS: readonly string[] = Object.freeze(['root']);

export const SURFACE_KINDS = ['permissions', 'hosts', 'binaries', 'secrets', 'slots', 'publicRoutes', 'webhooks'] as const;
export type SurfaceKind = (typeof SURFACE_KINDS)[number];

/** Everything a manifest asks a person to consent to, each as a sorted list of plain names. */
export type ConsentSurface = Record<SurfaceKind, string[]>;

function sorted(values: Iterable<string>): string[] {
  return [...new Set(values)].sort((a, b) => a.localeCompare(b));
}

/**
 * The consent surface of a manifest. A secret counts with its mode: moving
 * from `read` to `broker` is a new right. A program counts by every name it
 * may be launched under, aliases included.
 */
export function consentSurface(manifest: Pick<PluginManifest, 'permissions' | 'http' | 'provider' | 'secrets' | 'client' | 'routes' | 'webhooks'>): ConsentSurface {
  return {
    permissions: sorted(manifest.permissions),
    hosts: sorted((manifest.http?.hosts ?? []).map((entry) => entry.host)),
    binaries: sorted((manifest.provider?.binaries ?? []).flatMap((entry) => [entry.name, ...entry.aliases])),
    secrets: sorted((manifest.secrets ?? []).map((entry) => `${entry.name}:${entry.mode}`)),
    slots: sorted((manifest.client?.slots ?? []).filter((slot) => SENSITIVE_SLOTS.includes(slot))),
    publicRoutes: sorted((manifest.routes?.publicPaths ?? []).map((entry) => `${entry.method} ${entry.path}`)),
    webhooks: sorted((manifest.webhooks ?? []).map((entry) => entry.name)),
  };
}

export type SurfaceDiff = {
  added: ConsentSurface;
  removed: ConsentSurface;
  /** Something was added: the update waits for a person's consent, whatever the auto-update switch says. */
  requiresConsent: boolean;
};

function emptySurface(): ConsentSurface {
  return { permissions: [], hosts: [], binaries: [], secrets: [], slots: [], publicRoutes: [], webhooks: [] };
}

export function diffSurface(installed: ConsentSurface, incoming: ConsentSurface): SurfaceDiff {
  const added = emptySurface();
  const removed = emptySurface();
  for (const kind of SURFACE_KINDS) {
    const before = new Set(installed[kind]);
    const after = new Set(incoming[kind]);
    added[kind] = incoming[kind].filter((name) => !before.has(name));
    removed[kind] = installed[kind].filter((name) => !after.has(name));
  }
  return { added, removed, requiresConsent: SURFACE_KINDS.some((kind) => added[kind].length > 0) };
}

/**
 * What the index alone tells of a version: its permissions. The rest of the
 * surface is only known from the package itself, once downloaded, so this is
 * a lower bound — `true` is certain, `false` is decided again on the archive.
 */
export function indexAddsPermissions(installed: Pick<PluginManifest, 'permissions'>, entry: Pick<IndexVersion, 'permissions'>): string[] {
  const held = new Set<string>(installed.permissions);
  return sorted(entry.permissions.filter((permission) => !held.has(permission)));
}

// ---------------------------------------------------------------------------
// Detection
// ---------------------------------------------------------------------------

/** An installed plugin the catalog may update: one a marketplace key signed. */
export type InstalledPlugin = {
  id: string;
  pkg: string;
  version: string;
  manifest: PluginManifest;
};

export type UpdateCheckOptions = {
  channel: MarketplaceChannel;
  /** `PLUGIN_API_VERSION` of this daemon. */
  apiVersion: number;
  /** The Node plugins run on. */
  node: string;
  isRevoked?: (subject: RevocationSubject) => RevocationVerdict;
};

/** Why a newer version is not offered. */
export type Incompatibility =
  | { reason: 'api'; apiVersion: number }
  | { reason: 'node'; range: string };

export type AvailableUpdate = {
  id: string;
  pkg: string;
  from: string;
  to: IndexVersion;
  /** Permissions the index says the new version adds; the archive may add more (`indexAddsPermissions`). */
  addedPermissions: string[];
  /** A Pro plugin: its archive is downloaded with the licence (`pro-download.ts`). */
  pro?: true;
};

export type UpdateCheck = {
  available: AvailableUpdate[];
  /** A newer version exists but this daemon cannot run it: shown, never offered. */
  incompatible: Array<{ id: string; from: string; version: string; needs: Incompatibility }>;
};

function onChannel(entry: IndexVersion, channel: MarketplaceChannel): boolean {
  return channel === 'beta' || entry.channel === 'stable';
}

export function incompatibility(entry: IndexVersion, options: Pick<UpdateCheckOptions, 'apiVersion' | 'node'>): Incompatibility | null {
  if (entry.apiVersion > options.apiVersion) return { reason: 'api', apiVersion: entry.apiVersion };
  // An unreadable range is left to the install path, which reads the package itself.
  if (nodeRangeSatisfied(entry.engines.node, options.node) === false) return { reason: 'node', range: entry.engines.node };
  return null;
}

/**
 * The newest version of `plugin` above `installed` that this daemon can run,
 * on the channel asked for; and, when a still newer one cannot run, that one.
 */
export function pickUpdate(
  plugin: IndexPlugin,
  installed: string,
  options: UpdateCheckOptions,
): { offer: IndexVersion | null; blocked: { version: string; needs: Incompatibility } | null } {
  const newer = plugin.versions
    .filter((entry) => entry.yanked === null && onChannel(entry, options.channel))
    .filter((entry) => (compareMarketplaceVersions(entry.version, installed) ?? 0) > 0)
    .filter((entry) => !options.isRevoked?.(subjectOfIndexVersion(plugin.id, entry)).revoked)
    .sort((a, b) => compareMarketplaceVersions(b.version, a.version) ?? 0);
  let blocked: { version: string; needs: Incompatibility } | null = null;
  for (const entry of newer) {
    const needs = incompatibility(entry, options);
    if (!needs) return { offer: entry, blocked };
    blocked ??= { version: entry.version, needs };
  }
  return { offer: null, blocked };
}

export function findUpdates(installed: readonly InstalledPlugin[], index: CatalogIndexPayload | null, options: UpdateCheckOptions): UpdateCheck {
  const out: UpdateCheck = { available: [], incompatible: [] };
  if (!index) return out;
  const byId = new Map(index.plugins.map((plugin) => [plugin.id, plugin]));
  for (const plugin of installed) {
    const listed = byId.get(plugin.id);
    if (!listed || !isMarketplaceVersion(plugin.version)) continue;
    const { offer, blocked } = pickUpdate(listed, plugin.version, options);
    if (offer) {
      out.available.push({
        id: plugin.id, pkg: plugin.pkg, from: plugin.version, to: offer,
        addedPermissions: indexAddsPermissions(plugin.manifest, offer),
        ...(listed.access === 'pro' ? { pro: true as const } : {}),
      });
    }
    if (blocked) out.incompatible.push({ id: plugin.id, from: plugin.version, version: blocked.version, needs: blocked.needs });
  }
  out.available.sort((a, b) => a.id.localeCompare(b.id));
  out.incompatible.sort((a, b) => a.id.localeCompare(b.id));
  return out;
}

/** `id@version`: one update, the unit a notification wave counts. */
export function updateKey(update: Pick<AvailableUpdate, 'id'> & { to: Pick<IndexVersion, 'version'> }): string {
  return `${update.id}@${update.to.version}`;
}
