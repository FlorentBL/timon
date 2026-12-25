import type { Request, Router } from 'express';
import { fallbackFor } from '../../backend-fallback.js';
import { dbApi } from '../../db.js';
import { isLoopbackPeer } from '../../http-peer.js';
import { agentCommunicationAllowed } from '../../users/agent-permissions.js';
import { requireAuth } from '../../users/identity.js';
import { scopedDb } from '../../users/scoped-db.js';
import { isReadOnlySource } from '../../read-only-mission.js';
import { reauthenticate } from '../http/auth.js';
import { runSubagent } from './subagents.js';
import { SubagentError } from './subagent-runner.js';
import { READ_TOOLS, type ReadAccess } from './subagent-read.js';
import { accountConfinement } from '../../account-confinement.js';
import { loadConfig } from '../../agent-config.js';
import { missionExtraDirs } from '../../project-extra-dirs.js';
import { projectOfTask } from '../../browser-project.js';
import { config } from '../../config/load.js';
import { resolveMissionCwd } from '../../mission-cwd.js';
import { projectFromCwd } from '../../task-project.js';
import { isConversionSource } from '../../users/conversion-mission.js';

/**
 * Read as the owner, never unscoped: a mission its owner can no longer see
 * (project access withdrawn) loses its rights with it.
 */
function missionSeenBy(missionId: string, ownerId: string, pluginOwner?: string) {
  return scopedDb({ id: ownerId, isSuperadmin: false, permissions: [], ...(pluginOwner ? { pluginOwner } : {}) }).getMission(missionId);
}

/**
 * What a mission may hand to a reading subagent: its own working folder and its
 * extra folders, never more. A mission that reads no file itself (the
 * conversion of a recording, an agent refused the readers) hands none.
 */
function missionReadAccess(missionId: string, ownerId: string, pluginOwner?: string): ReadAccess {
  const mission = missionSeenBy(missionId, ownerId, pluginOwner);
  if (!mission) throw new SubagentError(403, 'subagent_refused', 'The caller no longer has access to this mission.');
  const cfg = loadConfig(mission.agent_name);
  const cwd = resolveMissionCwd({
    cwdOverride: mission.cwd_override, agentCwd: cfg.cwd,
    taskProject: projectOfTask(mission.task_id), agentProject: cfg.project,
  });
  const project = cfg.project ?? projectFromCwd(cfg.cwd) ?? null;
  const readsNothing = isConversionSource(mission.source_meta)
    // A rule scoped to some paths (`Read(…)`) counts too: the subagent would not carry it.
    || (cfg.disallowed_tools ?? []).some((rule) => READ_TOOLS.includes(rule.split('(')[0]!.trim()));
  const owner = dbApi.getUserById(ownerId)!;
  return {
    roots: readsNothing ? [] : [
      ...(cwd ? [cwd] : []),
      ...missionExtraDirs(mission.agent_name, project).map((dir) => dir.path),
    ],
    viewer: {
      id: ownerId, isSuperadmin: Boolean(owner.is_superadmin), permissions: dbApi.listPermissionsForUser(ownerId),
      ...(pluginOwner ? { pluginOwner } : {}),
    },
    confined: accountConfinement(mission.owner_user_id, config(), (id) => dbApi.getUserById(id)).confined,
    project,
  };
}

/** `ownerId` is the account it runs for; a mission of a plugin's job (`pluginOwner`) belongs to the plugin. */
function missionCanRun(missionId: string, ownerId: string, pluginOwner?: string): boolean {
  // Remote mission tokens are capped to reads and notifications. The local
  // communication exception must never restore the owner's launch rights.
  if (dbApi.missionRemoteOrigin(missionId)) return false;
  const mission = missionSeenBy(missionId, ownerId, pluginOwner);
  const owner = dbApi.getUserById(ownerId);
  return mission?.status === 'running' && dbApi.missionWorksFor(mission, ownerId)
    && !isReadOnlySource(mission.source_meta) && owner?.status === 'active'
    && agentCommunicationAllowed(owner, dbApi.listPermissionsForUser(owner.id), 'missions:spawn');
}

export function authorizeSubagent(req: Request) {
  const auth = req.auth;
  if (auth?.kind === 'daemon-token' && isLoopbackPeer(req)
      && req.get('origin') === undefined && req.get('sec-fetch-site') === undefined) {
    return {
      key: 'operator', ownerId: auth.user?.id ?? null, stillAllowed: () => true,
      readAccess: (): ReadAccess => ({ roots: null, viewer: null, confined: false, project: null }),
    };
  }
  if (auth?.kind === 'api-token' && auth.missionId && auth.user) {
    const missionId = auth.missionId;
    const ownerId = auth.user.id;
    const stillAllowed = (): boolean => {
      const live = reauthenticate(req, auth)?.auth;
      return live?.missionId === missionId && missionCanRun(missionId, ownerId, auth.pluginOwner);
    };
    // `missionId` sends the run's lifecycle to this mission's thread; the operator branch has none and writes nothing.
    if (missionCanRun(missionId, ownerId, auth.pluginOwner)) return {
      key: JSON.stringify([ownerId, missionId]), ownerId, missionId, stillAllowed,
      readAccess: () => missionReadAccess(missionId, ownerId, auth.pluginOwner),
      seriesFallback(backend: string) {
        const task = dbApi.getTaskByMission(missionId);
        const fallback = fallbackFor(backend, {
          seriesId: dbApi.seriesIdForMission(missionId) ?? missionId,
          scope: task?.type ?? 'orchestrator', planGroup: task?.plan_group, declaredOnly: true,
        });
        return fallback?.model ? { backend: fallback.backend, model: fallback.model } : null;
      },
    };
  }
  return null;
}

export function registerSubagentRoutes(router: Pick<Router, 'post'>, run = runSubagent): void {
  router.post('/api/subagents', async (req, res) => {
    // Only the local CLI's daemon credential or a token bound to a running local owned mission can launch.
    if (!requireAuth(req, res)) return;
    const caller = authorizeSubagent(req);
    if (!caller) {
      res.status(403).json({ error: 'subagent_refused', message: 'A running local owned mission or a CLI credential is required.' });
      return;
    }
    const controller = new AbortController();
    const disconnect = (): void => controller.abort();
    res.once('close', disconnect);
    try {
      const result = await run(caller, req.body, controller.signal);
      if (!controller.signal.aborted) res.json(result);
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof SubagentError) {
        res.status(error.status).json({ error: error.code, message: error.message });
      } else {
        // Build and exit errors can contain filesystem paths, provider credentials or the prompt.
        res.status(502).json({ error: 'subagent_failed', message: 'The subscription CLI failed to complete the prompt.' });
      }
    } finally {
      res.removeListener('close', disconnect);
    }
  });
}
