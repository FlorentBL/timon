---
type: added
---
A trigger or incoming webhook that creates a task can now keep it on the agent it names, never rerouted by the project's roles: set `strict_agent` on its task action, or pass `--strict-agent` with `timon trigger create --task-agent`.
