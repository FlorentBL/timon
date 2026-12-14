
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Variable: PROVIDER\_TRANSPORTS

> `const` **PROVIDER\_TRANSPORTS**: readonly \[`"stdio-persistent"`, `"process-per-turn"`, `"remote"`\]

Who owns the process, and for how long.
  - `stdio-persistent`: one process for the whole mission; follow-up turns
    are written to its stdin (claude, ACP agents).
  - `process-per-turn`: one process per turn, started with the provider's
    own resume mechanism (codex, grok, copilot).
  - `remote`: no process at all; the session is a connection.
