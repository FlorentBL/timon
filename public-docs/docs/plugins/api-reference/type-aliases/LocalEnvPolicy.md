
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: LocalEnvPolicy

> **LocalEnvPolicy** = `object`

What a USER-ADDED profile (a `~/.timon/backends/*.json` file, or the form
that writes one) may name in `env` — declared BY the dialect, because only
the dialect knows what its CLI reads.

The rule is positive and fails closed: a dialect that declares nothing lets
a data file set nothing. A blacklist over the environment namespace cannot
be closed — `GIT_CONFIG_KEY_0`, `npm_config_script_shell`, `RUBYOPT`,
`JAVA_TOOL_OPTIONS`, `PAGER` each turn a data file into code through a
different door, and the next one is always unlisted. Naming what a provider
legitimately needs is a finite job; naming what an operating system can
execute is not.

Nothing outside the product may widen this: it is code shipped with the
dialect, not configuration. A real provider that needs a name we left out is
a change to the dialect, reviewed like any other.

## Properties

### names

> `readonly` **names**: readonly `string`[]

Exact names, in full.

***

### prefixes

> `readonly` **prefixes**: readonly `string`[]

Families, `PREFIX_` included, accepted whole.

***

### renameUnder?

> `readonly` `optional` **renameUnder?**: `string`

One of `prefixes`, suggested in the refusal of a foreign name
 (`OPENROUTER_API_KEY` → `BACKEND_OPENROUTER_API_KEY`). A hint only.
