// Generated from packages/sdk/src/contract/worktrees.ts by packages/sdk/scripts/gen-daemon-contract.mjs: do not edit.
/** The worktree of a task, as a plugin sees it. Every field but `taskId` is `null` until one exists. */
export type PluginWorktree = Readonly<{
    taskId: string;
    path: string | null;
    branch: string | null;
    /** The branch the worktree was cut from. */
    base: string | null;
    /** Set once the branch was merged. */
    mergedCommitSha: string | null;
}>;
/** `invalid` (input, no working directory, not a git repo), `not_found`,
 *  `conflict` (already exists, or not merged), `failed` (git refused),
 *  `module_disabled` (`@timon/kanban-code` is off). */
export type PluginWorktreeErrorCode = 'invalid' | 'not_found' | 'conflict' | 'failed' | 'module_disabled';
