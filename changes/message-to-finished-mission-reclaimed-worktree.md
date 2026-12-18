---
type: fixed
---
A chat message (or a backend switch) sent to a finished mission whose task
worktree was already cleaned up no longer leaves it stuck "running" for up to
ten minutes with the message lost: it is now refused at once, with a notice
explaining the task's folder was removed on purpose and will not come back.
