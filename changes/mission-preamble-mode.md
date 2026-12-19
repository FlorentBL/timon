---
type: added
---
A mission or a Kanban task can be launched with a shorter Timon preamble: `--preamble minimal` keeps the safety rules and drops the tool tables, `none` drops it entirely for accounts that may set the agent's prompt (`timon spawn`, `timon task create`, and the `preamble` field of `mission_spawn` and `kanban_add`).
