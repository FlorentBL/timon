/**
 * The remote origin of a mission or a task: work another machine caused
 * (`remote-execution.ts` says what it takes to run it).
 *
 * The mark is written by the daemon alone, from the call path: a plugin's
 * `ctx.missions.spawn({ remote })` or `ctx.kanban.add({ remote })`. A client
 * cannot carry it: `spawnAgent` drops the key from any source meta it did not
 * write itself, and no route maps a task's `remote_origin`. The mark only
 * tightens, and it is inherited: a mission is remote when it, its fork source,
 * its parent mission, its task or the task that task follows is
 * (`dbApi.missionRemoteOrigin`), so a remote mission cannot shed it by
 * starting other work.
 *
 * Leaf module: `db.ts` reads it, so it imports nothing of the daemon.
 */

export type RemoteOrigin = { readonly machine: string };

/** Key of the mark in a mission's source meta. */
export const REMOTE_ORIGIN_META_KEY = 'timon_remote_origin';

/** Longest machine label kept: it names the peer in refusals and in the audit. */
export const REMOTE_MACHINE_MAX_CHARS = 200;

const CONTROL = /[\u0000-\u001f\u007f]/;

/** The origin a caller handed, checked, or null when it is not one. */
export function parseRemoteOrigin(value: unknown): RemoteOrigin | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const machine = (value as { machine?: unknown }).machine;
  if (typeof machine !== 'string') return null;
  const trimmed = machine.trim();
  if (!trimmed || trimmed.length > REMOTE_MACHINE_MAX_CHARS || CONTROL.test(trimmed)) return null;
  return { machine: trimmed };
}

/** A stored mark (a task's `remote_origin` column): JSON of the origin. Malformed reads as remote, never as local. */
export function readStoredRemoteOrigin(stored: string | null | undefined): RemoteOrigin | null {
  if (!stored) return null;
  try {
    return parseRemoteOrigin(JSON.parse(stored)) ?? { machine: 'unknown machine' };
  } catch {
    return { machine: 'unknown machine' };
  }
}

/** The mark in a mission's source meta (the stored JSON), or null. */
export function remoteOriginOfSourceMeta(sourceMeta: string | null | undefined): RemoteOrigin | null {
  if (!sourceMeta) return null;
  let meta: unknown;
  try {
    meta = JSON.parse(sourceMeta);
  } catch {
    return null;
  }
  if (meta === null || typeof meta !== 'object' || Array.isArray(meta)) return null;
  const mark = (meta as Record<string, unknown>)[REMOTE_ORIGIN_META_KEY];
  if (mark === undefined) return null;
  return parseRemoteOrigin(mark) ?? { machine: 'unknown machine' };
}

/**
 * The source meta a spawn stores: the caller's, without any mark it carried,
 * and with the daemon's own when the call path gave one.
 */
export function sourceMetaWithRemoteOrigin(meta: unknown, origin: RemoteOrigin | null): unknown {
  const isObject = meta !== null && typeof meta === 'object' && !Array.isArray(meta);
  if (!isObject) return origin ? { ...(meta === undefined ? {} : { value: meta }), [REMOTE_ORIGIN_META_KEY]: origin } : meta;
  const rest = { ...(meta as Record<string, unknown>) };
  delete rest[REMOTE_ORIGIN_META_KEY];
  return origin ? { ...rest, [REMOTE_ORIGIN_META_KEY]: origin } : rest;
}

/** Whether a caller's source meta tries to carry the mark. */
export function metaCarriesRemoteOrigin(meta: unknown): boolean {
  return meta !== null && typeof meta === 'object' && !Array.isArray(meta)
    && Object.hasOwn(meta as Record<string, unknown>, REMOTE_ORIGIN_META_KEY);
}

/**
 * What the Timon token of a remote mission may do, whoever owns it: read and
 * notify. Never create a task, an agent, a trigger, a skill, an MCP server or
 * a secret: each would run later, on this machine, outside the remote mark.
 * Closing its own task needs no right (the route's own exception).
 */
export const REMOTE_MISSION_TOKEN_PERMISSIONS: readonly string[] = Object.freeze([
  'kanban:read',
  'missions:read',
  'trace:read',
  'notify',
]);

/** The rights of a remote mission's token: its own, capped. A `*` reads as everything, capped all the same. */
export function capRemoteMissionPermissions(permissions: readonly string[] | undefined): string[] {
  if (!permissions) return [];
  if (permissions.includes('*')) return [...REMOTE_MISSION_TOKEN_PERMISSIONS];
  return permissions.filter((permission) => REMOTE_MISSION_TOKEN_PERMISSIONS.includes(permission));
}
