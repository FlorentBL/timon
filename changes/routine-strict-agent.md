---
type: added
---
A routine can now name the agent that runs its tasks, the project's orchestrator included, without being handed to the agent the project assigns that task type to (`timon routine create --strict-agent`, `strict_agent` in the routine tools, or `strictAgent` from a plugin's `ctx.routines`).
