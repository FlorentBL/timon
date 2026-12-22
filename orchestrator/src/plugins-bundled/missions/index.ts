/**
 * Module `@timon/missions` — a mission's lifecycle: launch, resume,
 * interruption, backend swap, inter-agent messages, permission cards.
 * Tier `core`.
 *
 * Registration order is load-bearing: `/api/missions/search` MUST precede
 * `/api/missions/:id`, otherwise `search` gets captured as an id. It is
 * kept exactly as it was in `index.ts`.
 *
 * Routes extracted verbatim from `index.ts` (step 1.4).
 */
import { existsSync } from 'node:fs';
import type { Context } from '@deepseek-ai/cordis';
import type { ModuleManifest } from '../../kernel/registry.js';
import { registerRoutes } from './routes.js';
import { registerSubagentRoutes } from './subagent-routes.js';
import { handleReadOnlyMessage } from '../../read-only-messages.js';
import { READ_ONLY_MESSAGE_PATH } from '../../read-only-mission.js';
import { startPermissionExpiry } from '../../permissions.js';
import { startElicitationExpiry } from '../../elicitations.js';
import { startStdioBridgeLifecycle } from '../../mcp-stdio-bridges.js';
import { startMissionTitles } from '../../mission-titles.js';
import { purgeChatAttachmentsSteps } from '../../chat-attachments.js';
import { purgeProviderScratchSteps, trimProviderCachesSteps } from '../../backends/provider-scratch.js';
import { dbApi } from '../../db.js';
import { purgeMissionTmpDirsSteps, purgeOrphanAgentPackageCaches } from '../../mission-fence-target.js';
import { isRunning, turnPreparing } from '../../agent.js';
import { whenHttpListening } from '../../http-ready.js';
import { runInSlices } from '../../sliced-work.js';
import { agentDir, TIMON_HOME } from '../../paths.js';
import { settingNum } from '../../settings.js';
import { startEgressProxy } from '../../egress/service.js';
import { pruneEgressJournal } from '../../egress/journal.js';
import { registerEgressRoutes } from '../../egress/routes.js';
import { registerFenceGrantRoutes } from './fence-grant-routes.js';
import { registerMissionShareRoutes } from './share-routes.js';
import { stopMissionsOfAccount, stopMissionsOfBlockedAccounts, stopMissionsOutOfProject } from '../../account-revocation.js';
import { killAgent } from '../../agent.js';
import { onProjectMembershipChange } from '../../users/project-access.js';
import { LIVE_CONNECTION_SWEEP_MS } from '../../users/live-connections.js';
import { onAccountChange } from '../../users/account-changes.js';
import { bus, type BusEvent } from '../../bus.js';

export const manifest: ModuleManifest = {
  name: '@timon/missions',
  tier: 'core',
  inject: ['http', 'db'],
};

export const name = manifest.name;
export const inject = manifest.inject;

/** How often the cleanup runs. An hour is plenty for a 30-day retention, and
 *  keeps the first pass close enough to a restart to be observable. */
const PURGE_EVERY_MS = 3_600_000;

/**
 * Deletes the chat attachments of missions finished long enough ago.
 *
 * The decision is never taken on age alone: a directory is named after its
 * mission, and the lifetime below is read from the database. A running
 * mission — including one a resume brought back to life, which `reopenMission`
 * puts back to `running` with a null `ended_at` — is never touched, whatever
 * its age. That is the whole point of naming the directories: a blind cleanup
 * could always delete a file an agent still needs.
 */
function missionLifetime(missionId: string): MissionLifetime | null {
  // A turn on its way (a resume) or a process alive counts as live before the row
  // says so: the sweep runs beside the API, and the purge route refuses the same.
  if (isRunning(missionId) || turnPreparing(missionId)) return { live: true, endedAt: null };
  const mission = dbApi.getMission(missionId);
  if (!mission) return null; // orphan: the caller falls back on the directory date
  return { live: mission.status === 'running' || mission.ended_at == null, endedAt: mission.ended_at };
}

type MissionLifetime = { live: boolean; endedAt: number | null };
type Lifetime = (missionId: string) => MissionLifetime | null;

/** The egress journal's age limit and global cap (the per-mission cap holds at every insert). */
function pruneEgress(): void {
  try {
    const removed = pruneEgressJournal();
    if (removed > 0) console.log(`[egress] ${removed} journal row(s) past retention removed`);
  } catch (err) {
    console.warn(`[egress] journal sweep failed: ${(err as Error).message}`);
  }
}

function* purgeOnce(lifetime: Lifetime): Generator<void, void> {
  const ttl = settingNum('TIMON_CHAT_ATTACHMENT_TTL_MS');
  if (ttl <= 0) return; // cleanup disabled by configuration
  const outcome = yield* purgeChatAttachmentsSteps(lifetime, ttl);
  if (outcome.removed.length) {
    console.log(`[attachments] ${outcome.removed.length} mission folder(s) cleaned up `
      + `(${outcome.keptLive} live, ${outcome.keptRecent} within retention)`);
  }
}

/**
 * Same rule for the provider's per-mission folders: a CLI's session store (codex's
 * rollout) lives there, so a kill no longer removes it (TIM-0111) — this does, once
 * the mission has been over for the retention. Nothing removed them before: an
 * install kept every reaped mission's folder forever.
 */
function* purgeProviderSessions(lifetime: Lifetime): Generator<void, void> {
  // Not tied to the retention: what goes is downloaded again, never the conversation.
  const trim = yield* trimProviderCachesSteps(lifetime);
  if (trim.missions) {
    console.log(`[provider-scratch] ${(trim.bytes / 1_048_576).toFixed(1)} MB of CLI caches freed `
      + `in ${trim.missions} finished mission folder(s)`);
  }
  const ttl = settingNum('TIMON_PROVIDER_SESSION_TTL_MS');
  if (ttl <= 0) return;
  const outcome = yield* purgeProviderScratchSteps(lifetime, ttl);
  if (outcome.removed.length) {
    console.log(`[provider-scratch] ${outcome.removed.length} mission folder(s) cleaned up `
      + `(${outcome.keptLive} live, ${outcome.keptRecent} within retention)`);
  }
}

/** The temporary folders missions were handed as `TMPDIR`, fenced or not, once the mission is over. */
function* purgeMissionTmp(lifetime: Lifetime): Generator<void, void> {
  const removed = yield* purgeMissionTmpDirsSteps(TIMON_HOME, lifetime);
  if (removed.length) console.log(`[fence] ${removed.length} temporary folder(s) of finished missions removed`);
  yield;
  const caches = purgeOrphanAgentPackageCaches(TIMON_HOME, (agent) => existsSync(agentDir(agent)));
  if (caches.length) console.log(`[fence] package cache(s) of ${caches.length} deleted agent(s) removed`);
}

export function apply(ctx: Context): void {
  // Mounted at the root: the routes already carry their public prefix,
  // moving them would break the front proxy, the CLI and the agents.
  // Shares first: `/api/missions/shared` must not be read as a mission id.
  registerMissionShareRoutes(ctx.http.router());
  registerRoutes(ctx.http.router());
  registerSubagentRoutes(ctx.http.router());
  // Authenticated by the credential of the mission's message server, before any other (`http/auth.ts`).
  ctx.http.router().post(READ_ONLY_MESSAGE_PATH, handleReadOnlyMessage);
  registerEgressRoutes(ctx.http.router());
  registerFenceGrantRoutes(ctx.http.router());

  // Expiry of the permission cards must be armed BEFORE the sweep of
  // zombie missions (done by `boot.ts` after the audit): otherwise the cards of
  // dead missions would stay open forever.
  ctx.effect(() => startPermissionExpiry());
  // Same for the MCP elicitations a mission left open.
  ctx.effect(() => startElicitationExpiry());

  // The stdio MCP servers the daemon runs for a mission end with it (TODO #1071).
  ctx.effect(() => startStdioBridgeLifecycle());

  // A conversation opened by hand gets a short title at the end of its first
  // turn (TODO #358); automated missions never do. Off the turn's path.
  ctx.effect(() => startMissionTitles().stop);

  // Missions' outbound traffic, journaled per mission, never blocked (TODO #590).
  ctx.effect(() => startEgressProxy());

  // A mission stops with its account's access: at once when the account is
  // disabled, at the next sweep for a licence that no longer serves it.
  ctx.effect(() => {
    const sweep = (): void => {
      try { stopMissionsOfBlockedAccounts(); stopMissionsOutOfProject(); }
      catch (err) { console.warn(`[access] mission sweep failed: ${(err as Error).message}`); }
    };
    const timer = setInterval(sweep, LIVE_CONNECTION_SWEEP_MS);
    timer.unref?.();
    const onEvent = (ev: BusEvent): void => { if (ev.kind === 'license_changed') sweep(); };
    bus.on('event', onEvent);
    const offAccount = onAccountChange((change) => {
      if (change.status !== 'active') stopMissionsOfAccount(change.userId);
    });
    // Removed from a project: that account's missions on it stop now, not at the next sweep.
    const offMembership = onProjectMembershipChange((userId) => {
      try { stopMissionsOutOfProject(Date.now(), killAgent, userId); }
      catch (err) { console.warn(`[access] project mission sweep failed: ${(err as Error).message}`); }
    });
    return () => { clearInterval(timer); bus.off('event', onEvent); offAccount(); offMembership(); };
  });

  ctx.effect(() => startMissionCleanup());
}

/** Every cleanup, in the historical order, one folder per step. */
function* purgeAll(lifetime: Lifetime): Generator<void, void> {
  yield* purgeOnce(lifetime);
  yield* purgeProviderSessions(lifetime);
  yield* purgeMissionTmp(lifetime);
  yield;
  pruneEgress();
}

/**
 * The cleanups, out of the boot's way: the first pass waits for the API to
 * listen (deleting thousands of folders took seconds before the port opened),
 * then every pass runs in slices so requests are served in between.
 *
 * The first pass decides as the boot-time pass did, before the zombie sweep:
 * a mission that ended after `startMissionCleanup` (one the sweep closed, or
 * one started and finished since) was running or unknown then, so it is kept
 * until the next pass. Returns the stop function.
 */
export function startMissionCleanup(opts: {
  whenReady?: (fn: () => void) => () => void;
  everyMs?: number;
  sliceMs?: number;
} = {}): () => void {
  const startedAt = Date.now();
  let stopped = false;
  let pass: Promise<void> | null = null;
  const run = (lifetime: Lifetime): void => {
    if (pass || stopped) return; // a pass still going covers this one
    pass = runInSlices(purgeAll(lifetime), { sliceMs: opts.sliceMs, stopped: () => stopped })
      .then(() => undefined, (err: unknown) => {
        console.warn(`[missions] cleanup pass failed: ${(err as Error).message}`);
      })
      .finally(() => { pass = null; });
  };
  const firstPass: Lifetime = (missionId) => {
    const life = missionLifetime(missionId);
    return life && life.endedAt != null && life.endedAt >= startedAt ? { live: true, endedAt: life.endedAt } : life;
  };
  const cancelWait = (opts.whenReady ?? whenHttpListening)(() => run(firstPass));
  const timer = setInterval(() => run(missionLifetime), opts.everyMs ?? PURGE_EVERY_MS);
  return () => { stopped = true; cancelWait(); clearInterval(timer); };
}
