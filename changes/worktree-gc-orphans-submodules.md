---
type: fixed
---
Finished tasks' leftover worktrees are now cleaned up even when their record was already cleared, worktrees with a clean submodule are no longer retried forever, and a worktree that cannot be removed is reported once and retried less often.
