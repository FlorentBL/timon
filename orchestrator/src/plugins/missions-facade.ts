/**
 * `ctx.missions` control and `ctx.traces` (API 10): what a plugin may do to a
 * mission once it exists — redirect it, stop it, summarise it, fork it, search
 * the history — as the CALLER sees it.
 *
 * Bounded like `ctx.missions.list`: in a request, the missions of that account;
 * in a job, the missions owned by `plugin:<id>`. A mission outside that view
 * answers `not_found`, never `forbidden`: existence is not disclosed. The
 * anonymous first-run caller (no viewer) reads, but never acts.
 *
 * Three permissions split the power: `missions:control` acts (send, kill, fork,
 * stop), `missions:transcript` reads what was said (search, summaries, span
 * payloads), `missions:read` stays the light view. Whatever burns the machine's
 * AI subscription (send, fork, summarize) also goes through the operator's
 * `pluginPolicy.spawn` approval and quota, exactly like a spawn.
 *
 * The heavy daemon modules (`agent.js`, `summary.js`, `scope-stop.js`) are
 * imported on demand, like `daemonHost()`: loading a plugin must not pull the
 * dispatcher's import graph.
 */
import { dbApi, type DbViewer } from '../db.js';
import { loadConfig } from '../agent-config.js';
import { PLUGIN_OWNER_PREFIX } from '../users/api-tokens.js';
import {
  PRIVILEGED_CONFIG_PERMISSION, RESTRICTED, spawnOverrideRefusal, type OverrideAuthority,
} from '../users/privileged-overrides.js';
import { scopedDb } from '../users/scoped-db.js';
import { agentProjectAccess } from '../users/agent-access.js';
import { projectAllows } from '../users/project-access.js';
import { buildTraceView } from '../trace-view.js';
import { parseTimeBound } from '../mission-search.js';
import { pluginCallerAllows } from './als.js';
import { parseRemoteOrigin, REMOTE_MACHINE_MAX_CHARS, type RemoteOrigin } from '../remote-origin.js';
import { assertSpawnAllowed } from './policy.js';
import { sniffImageType } from './public-image.js';

import type {
  PluginMissionInput,
  PluginMissionErrorCode, PluginMissionSendResult, PluginMissionSummary, PluginMissionForkInput,
  PluginMissionFork, PluginMissionSearchFilter, PluginMissionSearchResult, PluginStopScope,
  PluginStopReport, PluginTraceOptions, PluginMissionSpawnOverrides,
} from './sdk-contract/missions.js';
export type {
  PluginMissionErrorCode, PluginMissionSendResult, PluginMissionSummary, PluginMissionForkInput,
  PluginMissionFork, PluginMissionSearchFilter, PluginMissionSearchResult, PluginStopScope,
  PluginStopReport, PluginTraceOptions, PluginMissionSpawnOverrides,
} from './sdk-contract/missions.js';

export class PluginMissionError extends Error {
  constructor(readonly code: PluginMissionErrorCode, message: string = code) {
    super(message);
    this.name = 'PluginMissionError';
  }
}

/** Longest follow-up a plugin may send in one call (same ceiling as `/steer`). */
export const PLUGIN_SEND_MAX_CHARS = 20_000;
const SEARCH_QUERY_MAX_CHARS = 500;
const MAX_SPAWN_IMAGES = 6;
const MAX_SPAWN_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_SPAWN_IMAGE_BASE64 = 4 * Math.ceil(MAX_SPAWN_IMAGE_BYTES / 3);

/** Snapshot validated data before the facade awaits a permission check. */
export function parseSpawnImages(input: unknown): PluginMissionInput['images'] {
  if (input === undefined) return undefined;
  if (!Array.isArray(input) || input.length > MAX_SPAWN_IMAGES) {
    throw new PluginMissionError('invalid', '`images` must be an array of at most six images');
  }
  return Array.from(input, (raw: unknown) => {
    const { media_type, data } = (raw ?? {}) as { media_type?: unknown; data?: unknown };
    if (media_type !== 'image/png' && media_type !== 'image/jpeg' && media_type !== 'image/webp' && media_type !== 'image/gif') {
      throw new PluginMissionError('invalid', 'expected a PNG, JPEG, WebP or GIF image');
    }
    if (typeof data !== 'string' || !data.length || data.length > MAX_SPAWN_IMAGE_BASE64 || data.length % 4 !== 0
      || /[^A-Za-z0-9+/]/.test(data.replace(/={1,2}$/, ''))) {
      throw new PluginMissionError('invalid', 'expected base64 image data of at most 8 MiB');
    }
    const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
    // Only the signature needs decoding. Keep the bounded base64 for the provider.
    if (data.length * 3 / 4 - padding > MAX_SPAWN_IMAGE_BYTES
      || sniffImageType(Buffer.from(data.slice(0, 16), 'base64')) !== media_type) {
      throw new PluginMissionError('invalid', 'image data must match its format and be at most 8 MiB');
    }
    return { media_type, data };
  });
}

export type ScopedMissionControl = {
  send(missionId: string, text: string): Promise<PluginMissionSendResult>;
  kill(missionId: string): Promise<{ outcome: 'killed' | 'closed' }>;
  summarize(missionId: string, opts?: { force?: boolean }): Promise<PluginMissionSummary>;
  fork(missionId: string, input: PluginMissionForkInput): Promise<PluginMissionFork>;
  search(q: string, filter?: PluginMissionSearchFilter): Promise<PluginMissionSearchResult>;
  stopScope(scope: PluginStopScope): Promise<PluginStopReport>;
  /** Renames a mission as a human would (`manual`, never overwritten); `null` clears it. */
  rename(missionId: string, title: string | null): Promise<{ title: string | null }>;
  traces: { get(id: string, opts?: PluginTraceOptions): Promise<unknown | undefined> };
};

/** Longest title a plugin may set — the same bound as the HTTP rename. */
export const PLUGIN_TITLE_MAX_CHARS = 200;

export type MissionControlCallerScope = {
  pluginId: string;
  viewer: DbViewer | null;
  /** The manifest declares `missions:transcript`. */
  transcript: boolean;
};

/**
 * Same rule as the HTTP spawn (`spawnOverrideRefusal`), applied to a plugin
 * caller. A job, an anonymous caller or an account without
 * `agents:privileged-config` is RESTRICTED: it may only restate what the target
 * agent already declares (a model of the catalogue, a backend that arbitrates
 * tool uses per call). A privileged account may widen, up to its own level.
 */
export function assertSpawnOverrides(agent: string, o: PluginMissionSpawnOverrides, viewer: DbViewer | null): void {
  if (o.model === undefined && o.backend === undefined && !o.extraSkills && !o.extraMcp && !o.allow) return;
  for (const [key, value] of Object.entries({ model: o.model, backend: o.backend })) {
    if (value !== undefined && (typeof value !== 'string' || !value.trim())) throw new PluginMissionError('invalid', `\`${key}\` must be a non-empty string`);
  }
  for (const [key, value] of Object.entries({ extraSkills: o.extraSkills, extraMcp: o.extraMcp, allow: o.allow })) {
    if (value !== undefined && (!Array.isArray(value) || value.some((v) => typeof v !== 'string' || !v.trim()))) {
      throw new PluginMissionError('invalid', `\`${key}\` must be an array of non-empty strings`);
    }
  }
  const privileged = viewer !== null && !viewer.id.startsWith(PLUGIN_OWNER_PREFIX)
    && (viewer.isSuperadmin || pluginCallerAllows(viewer, PRIVILEGED_CONFIG_PERMISSION));
  const authority: OverrideAuthority = viewer?.isSuperadmin
    ? { relaxed: true, ceiling: null }
    : privileged ? { relaxed: true, ceiling: null, accountUser: viewer?.id ?? null } : RESTRICTED;
  let config = null;
  try { config = loadConfig(agent); } catch { /* unknown agent: the spawn itself refuses it */ }
  const refusal = spawnOverrideRefusal({
    backend_override: o.backend,
    model_override: o.model,
    extra_mcp_servers: o.extraMcp,
    extra_allowed_tools: o.allow,
  }, config, authority);
  if (refusal) throw new PluginMissionError('override_denied', refusal);
}

/**
 * `readOnly` (API 31): never combined with what widens a mission
 * (`extraMcp`, `allow`), on a backend that can keep it read-only. Checked before
 * the spawn so the plugin hears why; `spawnTurn` checks the backend again at
 * every turn, a quota fallback included. Returns the value as checked, a copy the
 * plugin can no longer change before the launch reads it.
 */
export async function assertReadOnlySpawn(agent: string, o: PluginMissionSpawnOverrides): Promise<PluginMissionSpawnOverrides['readOnly']> {
  const given = o.readOnly;
  if (given === undefined || given === false) return given;
  const { ReadOnlyOptions, readOnlyBackendRefusal } = await import('../read-only-mission.js');
  const readOnly = given === true ? true : ReadOnlyOptions.safeParse(given).data;
  if (!readOnly) {
    throw new PluginMissionError('invalid', '`readOnly` must be a boolean or a valid set of exceptions (`githubIssues`, `agentMessages`)');
  }
  if (o.extraMcp?.length || o.allow?.length) {
    throw new PluginMissionError('invalid', 'a read-only mission takes no `extraMcp` and no `allow`');
  }
  let backend: string | undefined = typeof o.backend === 'string' && o.backend.trim() ? o.backend : undefined;
  if (!backend) {
    try { backend = loadConfig(agent).backend; } catch { /* unknown agent: the spawn itself refuses it */ return readOnly; }
  }
  // On demand, like `daemonHost()`: loading a plugin must not pull the backends' graph.
  const { defaultBackendName } = await import('../backends/index.js');
  let resolved: string;
  try { resolved = backend ?? defaultBackendName(); } catch { throw new PluginMissionError('override_denied', 'no backend is available to run a read-only mission'); }
  const refusal = readOnlyBackendRefusal(resolved, readOnly !== true);
  if (refusal) throw new PluginMissionError('override_denied', refusal);
  return readOnly;
}

/**
 * `remote` (API 32): the origin, checked, or null when the caller gave none.
 * Refused before the spawn when this machine runs no remote mission at all, so
 * the plugin hears why without a mission row; the launch decides again, with
 * what depends on the agent (`fenceMissionCommand`).
 */
export async function assertRemoteSpawn(o: { remote?: unknown }): Promise<RemoteOrigin | null> {
  if (o.remote === undefined) return null;
  const origin = parseRemoteOrigin(o.remote);
  if (!origin) {
    throw new PluginMissionError('invalid', `\`remote\` must be { machine } with a printable machine name of at most ${REMOTE_MACHINE_MAX_CHARS} characters`);
  }
  // On demand, like `daemonHost()`: loading a plugin must not pull the launch graph.
  const { remoteExecutionNow } = await import('../resources.js');
  const capability = remoteExecutionNow();
  if (capability.state === 'refused') {
    throw new PluginMissionError('remote_execution_refused', `this machine runs no mission another machine causes (${capability.reason}): ${capability.detail}`);
  }
  return origin;
}

/**
 * Project sharing on a plugin's spawn or fork, like the HTTP spawn: starting
 * work on `agent` needs `launch` on its project, and one of a project the
 * caller may not see answers like an unknown agent. A job acts as the plugin
 * (`plugin:<id>`), which no membership names: the spawn policy bounds it.
 */
export function assertMayLaunchOn(agent: string, viewer: DbViewer | null): void {
  if (!viewer || viewer.id.startsWith(PLUGIN_OWNER_PREFIX)) return;
  const reach = agentProjectAccess(viewer, agent);
  if (!reach) return;
  if (reach.access.role === null) throw new PluginMissionError('not_found', 'agent not found');
  if (!projectAllows(viewer, reach.project, 'launch')) {
    throw new PluginMissionError('forbidden', 'the caller may not launch work on the agent\'s project');
  }
}

/** The plugin's own job, or a mission a job of it started (`DbViewer.pluginOwner`). */
function actsForPlugin(pluginId: string, viewer: DbViewer | null): boolean {
  const owner = `${PLUGIN_OWNER_PREFIX}${pluginId}`;
  return viewer !== null && (viewer.id === owner || viewer.pluginOwner === owner);
}

/** `newConversation` (API 36): checked, so a truthy string never decides which conversation a mission reads. */
export function parseNewConversation(input: unknown): boolean {
  if (input === undefined) return false;
  if (typeof input !== 'boolean') throw new PluginMissionError('invalid', '`newConversation` must be a boolean');
  return input;
}

/**
 * In a request, `ctx.missions.spawn` needs `missions:spawn` on the caller's
 * account, as `POST /api/missions` does: the manifest says the plugin MAY spawn,
 * never that its caller may. A mission's token lacks it by design (its cap),
 * and an anonymous request has no account to answer for. A job acts as the
 * plugin (`plugin:<id>`) and stays bounded by the spawn policy, and so does a
 * mission one of its jobs started when it calls the plugin back.
 */
export function assertMaySpawn(pluginId: string, viewer: DbViewer | null): void {
  if (actsForPlugin(pluginId, viewer)) return;
  if (!viewer) throw new PluginMissionError('forbidden', 'an authenticated caller is required');
  if (!pluginCallerAllows(viewer, 'missions:spawn')) {
    throw new PluginMissionError('forbidden', 'the caller lacks `missions:spawn`');
  }
}

function asPositiveLimit(raw: number | undefined, fallback: number, max: number): number {
  if (raw === undefined) return fallback;
  if (!Number.isFinite(raw) || raw < 1) throw new PluginMissionError('invalid', '`limit` must be a positive number');
  return Math.min(Math.floor(raw), max);
}

function timeBound(raw: string | number | undefined, key: string): number | undefined {
  if (raw === undefined) return undefined;
  const parsed = parseTimeBound(String(raw));
  if (parsed === null) throw new PluginMissionError('invalid', `\`${key}\` is not a time bound`);
  return parsed;
}

export function missionControlFor(scope: MissionControlCallerScope): ScopedMissionControl {
  const { pluginId, viewer } = scope;
  const job = actsForPlugin(pluginId, viewer);
  const db = () => scopedDb(viewer);

  const visible = (missionId: unknown) => {
    if (typeof missionId !== 'string' || !missionId) throw new PluginMissionError('invalid', 'a mission id is required');
    const mission = db().getMission(missionId);
    if (!mission) throw new PluginMissionError('not_found', 'mission not found');
    return mission;
  };
  // The anonymous first-run caller has no account to answer for: it never acts.
  const actor = (): DbViewer => {
    if (!viewer) throw new PluginMissionError('forbidden', 'an authenticated caller is required');
    return viewer;
  };
  // A request needs the right on the caller's own account; a job acts as the plugin.
  const accountAllows = (rights: readonly string[]): void => {
    if (job) return;
    if (!rights.some((right) => pluginCallerAllows(viewer, right))) {
      throw new PluginMissionError('forbidden', `the caller lacks ${rights.map((r) => `\`${r}\``).join(' or ')}`);
    }
  };

  return {
    async send(missionId, text) {
      actor();
      const mission = visible(missionId);
      if (typeof text !== 'string' || !text.trim() || text.length > PLUGIN_SEND_MAX_CHARS) {
        throw new PluginMissionError('invalid', `text must be a non-empty string of at most ${PLUGIN_SEND_MAX_CHARS} characters`);
      }
      assertSpawnAllowed(pluginId);
      const { sendToAgent, respawnWithResume, BackendExhaustedError } = await import('../agent.js');
      const { cooldownReason } = await import('../backend-fallback.js');
      // Not the human's bubble: the chat shows who spoke.
      const origin = { kind: 'system' as const, from: `plugin:${pluginId}`, mission_id: null };
      try {
        const outcome = await sendToAgent(mission.id, text, undefined, origin);
        if (outcome === 'turn_in_flight') {
          throw new PluginMissionError('turn_in_progress', 'a turn is in progress — wait for it to finish before sending');
        }
        if (outcome === 'no_live_process') {
          // The process died but the mission and its provider session survive: resume in place.
          const resumed = await respawnWithResume(mission.id, text, undefined, origin);
          if (!resumed) throw new PluginMissionError('not_running', 'the mission has no live process and cannot be resumed');
          return { resumed: true };
        }
        if (outcome === 'cwd_unusable') {
          // #567: a gone working directory (usually a disposed task worktree) is refused
          // outright, not silently reported as delivered — the fall-through below would
          // otherwise tell the plugin its turn ran when nothing happened.
          throw new PluginMissionError('not_running', 'the mission\'s working directory is gone and cannot be recreated');
        }
        return { resumed: false };
      } catch (err) {
        if (err instanceof PluginMissionError) throw err;
        if (err instanceof BackendExhaustedError) throw new PluginMissionError('backend_exhausted', `backend ${err.backend} is ${cooldownReason(err.backend)}`);
        throw new PluginMissionError('failed', (err as Error).message);
      }
    },

    async rename(missionId, title) {
      actor();
      const mission = visible(missionId);
      if (title !== null && (typeof title !== 'string' || title.length > PLUGIN_TITLE_MAX_CHARS)) {
        throw new PluginMissionError('invalid', `title must be null or a string of at most ${PLUGIN_TITLE_MAX_CHARS} characters`);
      }
      const clean = title === null ? null : title.replace(/\s+/g, ' ').trim() || null;
      // The plugin's echo is recognisable: the event carries its id as origin.
      dbApi.setMissionTitle(mission.id, clean, { kind: 'plugin', id: pluginId });
      return { title: clean };
    },

    async kill(missionId) {
      actor();
      const mission = visible(missionId);
      const { killAgent } = await import('../agent.js');
      const outcome = killAgent(mission.id, { source: `plugin ${pluginId}: missions.kill`, actor: viewer?.id ?? null });
      if (outcome === 'not_found') throw new PluginMissionError('not_running', 'no running agent for that mission');
      return { outcome };
    },

    async summarize(missionId, opts = {}) {
      actor();
      const mission = visible(missionId);
      assertSpawnAllowed(pluginId);
      const { summarizeMission } = await import('../summary.js');
      try {
        const out = await summarizeMission(mission.id, { force: opts.force === true });
        return { summary: out.summary, cached: out.cached };
      } catch (err) {
        throw new PluginMissionError('failed', (err as Error).message);
      }
    },

    async fork(missionId, input) {
      actor();
      accountAllows(['missions:spawn']);
      const mission = visible(missionId);
      if (typeof input?.to !== 'string' || !input.to.trim()) throw new PluginMissionError('invalid', '`to` (target agent) is required');
      if (input.message !== undefined && typeof input.message !== 'string') throw new PluginMissionError('invalid', '`message` must be a string');
      assertMayLaunchOn(input.to, viewer);
      assertSpawnAllowed(pluginId);
      const { forkMission } = await import('../summary.js');
      try {
        const out = await forkMission({ sourceMissionId: mission.id, targetAgent: input.to, continuation: input.message });
        return { missionId: out.missionId, cached: out.cached, ...(scope.transcript ? { summary: out.summary } : {}) };
      } catch (err) {
        throw new PluginMissionError('failed', (err as Error).message);
      }
    },

    async search(q, filter = {}) {
      if (typeof q !== 'string' || q.length > SEARCH_QUERY_MAX_CHARS) {
        throw new PluginMissionError('invalid', `q must be a string of at most ${SEARCH_QUERY_MAX_CHARS} characters`);
      }
      const { dbApi } = await import('../db.js');
      const query = q.trim();
      if (!query) return { q: '', count: 0, hits: [], progress: dbApi.missionSearchProgress() };
      let agents: string[] | undefined;
      if (filter.agent !== undefined) agents = [String(filter.agent)];
      else if (filter.project !== undefined) {
        const { listAgents } = await import('../agent.js');
        agents = listAgents().filter((a) => a.project === filter.project).map((a) => a.name);
      }
      const hits = db().searchMissions({
        q: query, agents,
        since: timeBound(filter.since, 'since'), until: timeBound(filter.until, 'until'),
        limit: asPositiveLimit(filter.limit, 30, 200),
      });
      return { q: query, count: hits.length, hits, progress: dbApi.missionSearchProgress() };
    },

    async stopScope(target) {
      const caller = actor();
      accountAllows(['missions:stop', 'missions:spawn']);
      const { StopBodySchema, stopScope, UnknownScopeError } = await import('../scope-stop.js');
      const parsed = StopBodySchema.safeParse(target);
      if (!parsed.success) throw new PluginMissionError('invalid', 'expected { agent: NAME } or { project: SLUG }');
      try {
        // A non-superadmin only ever stops its own rows (a job: the plugin's).
        return stopScope(parsed.data, { owner: caller.isSuperadmin ? undefined : caller.id, by: `plugin:${pluginId}` });
      } catch (err) {
        if (err instanceof UnknownScopeError) throw new PluginMissionError('not_found', err.message);
        throw new PluginMissionError('failed', (err as Error).message);
      }
    },

    traces: {
      async get(id, opts = {}) {
        if (typeof id !== 'string' || !id) throw new PluginMissionError('invalid', 'a trace or mission id is required');
        return buildTraceView(db(), id, {
          spanLimit: Math.min(asPositiveLimit(opts.spanLimit, 500, 2000), 2000),
          payload: scope.transcript && opts.payload === true,
          // `missions:read` sees the shape of a trace, not what the agents said.
          redactContent: !scope.transcript,
        });
      },
    },
  };
}
