/**
 * `ctx.projectMembership` (API 31, sensitive permission
 * `projects:membership-source`): a signed plugin names the members of each
 * project and reads how the core decides. See `users/project-access.ts` for the
 * decision itself, which stays in the core.
 */
import {
  isProjectRole, PROJECT_ROLE_ACTIONS, PROJECT_ROLES, projectAccess, projectSharingEnforced,
  ProjectMembershipSourceHeldError, registerProjectMembershipSource,
} from '../users/project-access.js';
import { dbApi } from '../db.js';
import type {
  PluginProjectAccess, PluginProjectAction, PluginProjectGrant, PluginProjectMembershipHandle,
  PluginProjectMembershipSource, PluginProjectRole,
} from './sdk-contract/projects.js';

export class ProjectMembershipError extends Error {
  constructor(public readonly code: 'not_trusted' | 'held' | 'invalid', message: string) {
    super(message);
    this.name = 'ProjectMembershipError';
  }
}

export function createProjectMembershipFacade(opts: {
  pluginId: string;
  assertPermission: () => void;
  /** Signed or shipped with the product: memberships never come from an unsigned plugin. */
  trusted: boolean;
  onUnload: (fn: () => void) => void;
}): PluginProjectMembershipSource {
  let release: (() => void) | null = null;
  opts.onUnload(() => { release?.(); release = null; });
  const guard = (): void => {
    opts.assertPermission();
    if (!opts.trusted) {
      throw new ProjectMembershipError('not_trusted', `plugin \`${opts.pluginId}\` is not signed: it cannot name project members`);
    }
  };
  return {
    register(fn: (userId: string) => readonly PluginProjectGrant[]): PluginProjectMembershipHandle {
      guard();
      if (typeof fn !== 'function') throw new ProjectMembershipError('invalid', 'the source is a function of an account id');
      let handle;
      try {
        handle = registerProjectMembershipSource(opts.pluginId, fn);
      } catch (err) {
        if (err instanceof ProjectMembershipSourceHeldError) throw new ProjectMembershipError('held', err.message);
        throw err;
      }
      release = handle.release;
      return { invalidate: (userId?: string) => handle.invalidate(userId) };
    },
    roles(): Readonly<Record<PluginProjectRole, readonly PluginProjectAction[]>> {
      guard();
      return Object.fromEntries(PROJECT_ROLES.map((role) => [role, [...PROJECT_ROLE_ACTIONS[role]]])) as Record<PluginProjectRole, PluginProjectAction[]>;
    },
    access(userId: string, project: string): PluginProjectAccess {
      guard();
      if (typeof userId !== 'string' || typeof project !== 'string') {
        throw new ProjectMembershipError('invalid', 'an account id and a project slug');
      }
      // Only an account is evaluated here: an unknown id would read as the
      // operator in the core's decision, which this question must never answer.
      if (!dbApi.getUserById(userId)) return { role: null, via: null, actions: [] };
      const access = projectAccess({ id: userId, isSuperadmin: false, permissions: [] }, project);
      const role = isProjectRole(access.role) ? access.role : null;
      return { role, via: access.via, actions: [...access.actions] };
    },
    enforced(): boolean {
      guard();
      return projectSharingEnforced();
    },
  };
}
