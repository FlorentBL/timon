/**
 * The skills Timon writes into the skills folder at boot. The daemon lists them
 * as `timon` skills like the user's own: their ids are what tells them apart.
 * Mirrors `SEEDED_SKILLS` of the daemon, which `shipped-skills.test.ts` checks.
 */
export const SHIPPED_SKILL_IDS: ReadonlySet<string> = new Set([
  'create-timon-plugin',
  'git-publish',
  'handle-browser-annotations',
  'learn-browser-recording',
  'timon-delegate',
  'timon-main-agent-setup',
  'timon-msg',
  'timon-onboarding',
  'timon-task',
  'timon-tour-automation',
  'timon-tour-beginner',
  'timon-tour-developer',
  'timon-workflow',
  'timon-workflow-author',
  'timon-worktree',
]);
