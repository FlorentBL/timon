
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: BackendProfile

> **BackendProfile** = `object`

Backend profile: "which binary, which env, which models".

A profile carries NO code — it names a `dialect` ("how we talk to the
CLI": buildSpawn/parseLine/extractSessionId) and injects its command,
env and provider config. Adding a provider that reuses an existing
dialect = registering one more profile, zero parsing code.

## Properties

### brand?

> `optional` **brand?**: `string`

Logo key, resolved to an SVG component by the UI.
Separates the profile's visual identity from its React implementation;
an unknown key degrades to a badge with the initial, never to an error.

***

### capabilities?

> `optional` **capabilities?**: `Partial`\<[`BackendCapabilities`](BackendCapabilities.md)\>

Cf. `BackendCapabilities`. Narrows the dialect's: a `false` here wins, a
 `true` cannot give back what the dialect declared it cannot do.

***

### cmd?

> `optional` **cmd?**: `string`

Binary to spawn. Absent → the dialect's.

***

### credentialDirs?

> `optional` **credentialDirs?**: readonly `string`[]

`credentialDirs` for ONE profile — folders, relative to the home folder, where the CLI keeps THIS
profile's sign-in, for a profile whose id differs from its dialect's (`ollama-cloud`
on `codex`, folder `.ollama`). The mission keeps them, every other backend has them
masked, and they REPLACE what the dialect declared for this profile: it does not
inherit the dialect's own folder. Listed in the manifest (`provider.credentialDirs`)
and held to the same rules as the dialect's (`credentialDirProblem`).

***

### custom?

> `optional` **custom?**: `boolean`

Served by a third-party provider rather than a first-party CLI (UI badge).

***

### defaultModel

> **defaultModel**: `string` \| `null`

Pre-selected model, or null if no known list.

***

### dialect

> **dialect**: `string`

Dialect that carries the parsing code. Id under which a provider plugin registered its dialect.

***

### disabled?

> `optional` **disabled?**: `boolean`

Explicit local availability and display order.

***

### env?

> `optional` **env?**: `Record`\<`string`, [`EnvValue`](EnvValue.md)\>

Env values set first, `envFrom` overriding them when its source exists.
A literal string is a fixed, NON-secret value; a credential is a
`{ secret: '<NAME>' }` reference to a vault entry, opened at each spawn.
A reference whose entry is missing or unreadable
makes the profile inactive, same as a missing `requiredEnv` variable.

***

### envFrom?

> `optional` **envFrom?**: `Record`\<`string`, `string`\>

Env to inject into the child process: `{ CHILD_SIDE_NAME: 'ORCHESTRATOR_SIDE_NAME' }`.
The value is read from the orchestrator's `process.env` AT EACH SPAWN —
no key is ever written into the repo, and none is kept between missions.

***

### fallbackRank?

> `optional` **fallbackRank?**: `number`

Where this backend stands among the candidates of the automatic quota
fallback (lowest first). Absent = never chosen automatically: a profile with
no declared rank is reachable only through an explicit fallback (task, series,
global setting), which is what a custom provider of unknown calibre should be.

***

### icon?

> `optional` **icon?**: `string`

Picture chosen by the user for this profile, when `brand` names no logo we
ship: an emoji, or a URL served by our OWN uploads route. Never an
arbitrary URL — a menu that fetched a third-party host on every opening
would leak the install and break offline, which is the case we serve.

***

### id

> **id**: `string`

Backend identifier exposed to the API / Kanban / UI.

***

### label

> **label**: `string`

Label in the UI selectors.

***

### minCliVersion?

> `optional` **minCliVersion?**: `string`

Oldest CLI version known to accept this profile's model list. Checked
once per daemon lifetime before the first spawn (`--version`): an older
CLI rejects the newest slugs with an error nobody can act on from the
chat.

***

### models

> **models**: [`CatalogModel`](CatalogModel.md)[]

Models offered in the UI. May be empty when the upstream list is not
 known from a reliable source — the UI then leaves the field free.

***

### modelsEndpoint?

> `optional` **modelsEndpoint?**: `object`

Endpoint that ENUMERATES the models actually served, when the provider
exposes one. Aggregators (Ollama Cloud) renew their offering
continuously: a list frozen in the code ages between two commits,
whereas upstream knows the truth. What is discovered takes precedence
over `models`, which remains the fallback (and the source of metadata:
`presetLabel`, `contextWindow`, labels).

#### authFrom?

> `optional` **authFrom?**: `Record`\<`string`, `string`\>

Headers to add, values read from the orchestrator's `process.env`:
 `{ Authorization: 'OLLAMA_API_KEY' }` → `Authorization: <value>`.
 Omitted when the enumeration is public.

#### format

> **format**: `"openai"`

Response schema. `openai` = `{ data: [{ id }] }`.

#### url

> **url**: `string`

Absolute URL to query with GET.

***

### providerConfig?

> `optional` **providerConfig?**: [`ProviderConfig`](ProviderConfig.md)

Custom provider to materialise in the CLI config (codex).

***

### rank?

> `optional` **rank?**: `number`

***

### requiredBinary?

> `optional` **requiredBinary?**: `string`

Binary whose ABSENCE from PATH makes the profile inactive, same as a
missing variable. For a CLI we cannot assume is present (installed
separately, backed by a third-party subscription): without this guard
the UI would offer a backend whose every mission would die ENOENT at
spawn. First-party CLIs do not declare it — their absence is an
install anomaly, not a missing capability.

***

### requiredEnv?

> `optional` **requiredEnv?**: `string`[]

`process.env` variables without which the profile is INACTIVE: it
enters neither the registry nor the catalogue, and the orchestrator
starts normally. A first-party profile declares none.

***

### slugPrefixes?

> `optional` **slugPrefixes?**: `string`[]

Literal prefixes claimed as a second resort by `backendForModel`.

***

### subscription?

> `optional` **subscription?**: `object`

How this backend is billed / authenticated, to display as-is in the
agent editor. DECLARATIVE on purpose: it is the only way to have a
provider-specific message without the UI comparing `backend.id` to a
literal name — adding a provider is writing its sentence here, not an
`if`.

#### note

> **note**: `string`

Sentence displayed under "Subscription" (markdown not interpreted).

#### planMaxToggle?

> `optional` **planMaxToggle?**: `boolean`

Show the "use plan max" toggle (option specific to the Claude Code
 CLI, with no equivalent elsewhere).

***

### supportedPermissionModes?

> `optional` **supportedPermissionModes?**: readonly [`PermissionMode`](PermissionMode.md)[]

The only permission modes THIS profile honours, for a profile whose models
cannot run every mode its dialect offers (`kimi` on the claude CLI: Claude
Code's `auto` needs a Claude model). Read before the dialect's
`supportedPermissionModes` and narrows it: a mode the dialect leaves out
stays out. Same rules as `PermissionStrategy.supportedModes`: known modes,
each once, `plan` included; `auto` left out (or an unset mode) runs in
`acceptEdits` when listed. Absent = the dialect's list.

***

### vendor?

> `optional` **vendor?**: `string`

VENDOR name, as displayed at the top of a column in the LLM selector
("Anthropic", "xAI"…). Distinct from `label`, which names the product
or the CLI ("Claude", "Codex (GPT)"): we pick a house first, then one
of its models. Absent → the UI falls back to `label`.
