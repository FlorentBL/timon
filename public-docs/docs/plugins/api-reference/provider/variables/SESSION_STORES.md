
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Variable: SESSION\_STORES

> `const` **SESSION\_STORES**: readonly \[`"global"`, `"per-mission"`\]

Where a mission's session lives (cf. `Backend.sessionStore`).
  - `global`      : store internal to the CLI, shared by all missions
                    (claude, `~/.claude`). A mission can resume another
                    mission's session.
  - `per-mission` : scratch built by TIMON for THIS mission (GROK_HOME,
                    CODEX_HOME). Outside its mission, the session cannot
                    be found.
