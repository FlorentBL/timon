/**
 * The folder a mission opens in (#143), decided in one place.
 *
 * Order: the mission's own `cwd_override` (a task worktree), then the agent's
 * `cwd`, then the folder registered for the project (the task's, else the
 * agent's), then nothing: the backends fall back to the daemon's own folder as
 * before. A project folder that is not a usable directory is skipped rather
 * than failing the mission, and no folder is ever made up.
 */
import { dbApi } from './db.js';
import { checkCwd } from './cwd-check.js';

export type MissionCwdInput = {
  cwdOverride?: string | null;
  agentCwd?: string | null;
  taskProject?: string | null;
  agentProject?: string | null;
};

export type MissionCwdDeps = {
  /** Registered folder of a project slug, null when it has none. */
  projectCwd: (slug: string) => string | null;
  usable: (path: string) => boolean;
};

const defaultDeps: MissionCwdDeps = {
  projectCwd: (slug) => dbApi.getProjectRow(slug.toLowerCase())?.cwd ?? null,
  usable: (path) => checkCwd(path).ok,
};

const text = (value: string | null | undefined): string | null => {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  return trimmed || null;
};

export function resolveMissionCwd(input: MissionCwdInput, deps: MissionCwdDeps = defaultDeps): string | null {
  const own = text(input.cwdOverride) ?? text(input.agentCwd);
  if (own) return own;
  const slug = text(input.taskProject) ?? text(input.agentProject);
  if (!slug) return null;
  const folder = text(deps.projectCwd(slug));
  return folder && deps.usable(folder) ? folder : null;
}
