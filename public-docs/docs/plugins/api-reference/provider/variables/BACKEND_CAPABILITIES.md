
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Variable: BACKEND\_CAPABILITIES

> `const` **BACKEND\_CAPABILITIES**: readonly \[`"worktree"`, `"timonMcp"`, `"attachments"`, `"timonPreamble"`\]

What a backend DECLARES it can do, known before any session opens — so the
dispatcher, the routes and the UI respect it instead of discovering it by
failing. Closed list:

  - `worktree`: the agent works in Timon's own folder (the agent's cwd, a
    task's git worktree). False for an agent that runs elsewhere — a remote
    gateway works in its own space, so a `code` task is refused for it.
  - `timonMcp`: Timon's MCP servers (kanban, messages, memory, ask) can be
    handed to the agent.
  - `attachments`: files other than images can be joined to a turn (they are
    announced by their path on Timon's disk, which only a local agent reads).
    The same reach decides whether a skill's file can be opened: without it
    and without `timonMcp`, a catalogue skill is pasted whole.
  - `timonPreamble`: Timon's runtime preamble (and its "your backend" block)
    may head the agent's system prompt. False for an agent that already has
    its own identity and runs elsewhere: it is sent the agent's own prompt
    (soul, role, system prompt, memory), nothing about Timon's folders.

Declared on the dialect and/or the profile (`capabilities`), resolved by
`backendCapabilities()`: absent = true, which is what every backend did
before the field existed. A profile can only NARROW its dialect, never widen
it.

Not to be confused with `SessionCapabilities`, which the handshake settles
for ONE session: the declared value is the ceiling, the session confirms or
narrows it (`timonMcp: true` and `mcp: false` = this agent turned the servers
down). Images are the session's business (`SessionCapabilities.image`), not
`attachments`.
