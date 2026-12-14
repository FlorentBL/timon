
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Variable: PERMISSION\_MODELS

> `const` **PERMISSION\_MODELS**: readonly \[`"mcp-bridge"`, `"sandbox"`, `"protocol"`, `"none"`\]

How the CLI arbitrates tool uses.

  - `mcp-bridge`: the CLI can delegate every non-pre-allowed tool use to an
    external tool (`--permission-prompt-tool`). TIMON hooks its
    `timon_ask` MCP onto it → Allow/Deny card in the UI + auto
    classifier.
  - `sandbox`: no round-trip possible during the turn; privileges are
    frozen at spawn by a sandbox level. `permission_mode` is then
    translated into a level by the dialect (cf. `sandboxModeForCodex`),
    and there is NEITHER a card NOR a classifier.
  - `protocol`: the agent speaks a bidirectional protocol (ACP) and may ask
    TIMON for a decision mid-turn as a REQUEST of that protocol
    (`session/request_permission`), answered through `SessionHost.
    requestPermission`. Same round trip as `mcp-bridge`, carried by the
    session driver instead of an injected MCP tool. What the agent never
    asks about stays under its own policy: a dialect shared by an agent that
    asks (Hermes) and one that never does (opencode) declares `protocol` —
    the channel exists, an agent that does not use it simply never triggers
    it. A dialect for an agent that ALWAYS decides alone declares `sandbox`
    (fixed privileges, no round trip, no card): no extra value is needed
    for "decides alone", and the UI and the preamble already say the right
    thing for it.
  - `none`: the CLI runs everything with no usable guard. No dialect is
    in this case today; the value exists so a future CLI can declare it
    explicitly instead of pretending to be one of the other two.
