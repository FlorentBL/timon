# Agent import

Built-in Timon plugin, written on the public plugin SDK only. It brings agents
from another tool (Hermes, Grok Bot, another agent tool, another Timon) into
Timon: an archive is staged, previewed, then applied. Tools that cannot export
on their own get the `timon-export` skill (below).

**Naming rule (the maintainer, 03/11/2026).** No text a user reads — UI, public docs,
CLI, CHANGELOG, error messages, the skill, this README (it ships in the
package) — names another product or sends to its tools. Details in
`docs/PROGRESS.md` and `docs/PLUGINS.md`.

Built in and enabled by default (`orchestrator/builtin-plugins.json`).
User guide: `public-docs/docs/usage/import-agents.md`.

## The assistant

Source → preview → result, in the plugin's settings category and in a dialog
opened from `agents.action` (Agents page menu), `bots.rail.action` (Bots) and `onboarding.agent`.
The preview lets the user rename each agent, pick its role (`research` by
default), project and working folder, and leave out its identity, memory,
skills, MCP servers, routines or team. Choices travel as `options` with
`preview` and `apply` once the engine answers `ready: true`
(`ImportRequest`, `AgentChoice` in `src/contract.ts`); only the fields the user
changed are sent, and « Import » waits for the preview of the last change.

The zip goes to `stage` as a binary body (`sendArchive` in `src/client.tsx`),
which the app relays as bytes up to 50 MiB (TODO #804). An app older than that
relay refuses it before the daemon, and the assistant says the upload is not
available.

## Settings

Declared in `timon.settings` of `package.json` (permission `settings`), read
at each call:

- `importMemoriesByDefault` (on): the memories box of each agent in the
  import preview, a pack's included, until the user changes it
  (`elements.memory` of the agent's choice wins).
- `exportMemoriesByDefault` (off): whether a team pack export carries the
  memories when the request does not say (`include.memories` wins). The
  plain export between one's own machines always carries them.

## Routes (`/api/plugins/agent-import/…`)

The import routes need a signed-in account allowed to create agents
(`agents:manage`); otherwise 401 / 403.

| Route | Body | Answer |
|---|---|---|
| `POST stage` | the zip itself, `Content-Type: application/zip` (or `application/x-zip-compressed`, `application/octet-stream`), 50 MiB at most | `201 { token, sha256, size, expiresAt }` |
| `POST preview` | `{ "token": "…", "options"?: ImportOptions }` | `{ archive, preview, ready: true }`, `preview.projects` listing the projects an agent may be put on (`[{ slug, name }]`, empty when they cannot be read); `422 invalid_manifest` without a valid manifest |
| `POST apply` | `{ "token": "…", "options"?: ImportOptions }` | spends the token, re-checks the SHA-256, then `{ agents, warnings }`, agent by agent |
| `POST discard` | `{ "token": "…" }` | `{ discarded: true }` |
| `POST folder/stage` | `{ "source": "markdown-agents" \| "yaml-agents", "path": "<absolute folder>" }` (`FolderStageRequest`), a superadmin person only (`403` otherwise) | `201 { folder, staged }` (`FolderStageResponse`), then `preview` / `apply` as above with `staged.token`; `200 { folder, staged: null }` when no file is recognised; `404` for a missing folder, `413` past the reader's ceilings |
| `GET hermes` | — | `{ found, label?, profiles: [{ name, displayName }] }`: the Hermes installation of the daemon's machine, never a path |
| `POST hermes/stage` | `{ "profiles"?: ["default", "coder"] }` (all when absent) | `201 { token, sha256, size, expiresAt }`, then `preview` / `apply` as above; `404` when Hermes or a profile is not found |
| `POST pack/stage` | `{ "plugin": "<id>", "document": "…", "installation"?: "new" | <n> }` (`PackStageRequest`) | `201 { token, sha256, size, expiresAt }`, then `preview` (with `pack`) / `apply`; `404` for a pack that is not an active team pack the account sees, `409 already_installed` when it is installed already, `422` for an invalid document |
| `GET packs` | — | `{ installations: PackInstallation[] }`: the account's installations of team packs, each with the agents it made (needs `agents:read` or `agents:manage`) |
| `POST packs/remove` | `{ "pack": "<id>", "installation": <n>, "removeAgents"?: true }` | `{ removed, trashed, failed }`: forgets the installation; its agents go to the agent trash only with `removeAgents` (a person only) |
| `GET export-skill` | — | the `timon-export` skill (`text/markdown`, `Content-Disposition: attachment; filename="SKILL.md"`) |

| `GET agents` | — | `{ agents: [{ name, role, project }] }`: what the account may export |
| `POST export` | `{ "agents": ["name", …] }` (1 to 100) or `{ "all": true }` | the zip itself (`application/zip`), `X-Timon-Agents: <count>`; `404 not_found` for an unknown agent, `413 too_large` past one manifest |
| `POST export/pack/preview` | `PackExportRequest`: one of `agents`, `all` or `team` (a team id), `pack: { id, label, description?, author?, version? }`, `include?: { memories?, identityDocs?, secretNames?, roles?, pipelines? }` | `PackExportPreview`: the zip's entries, per agent what it carries and what stays here, the count of paths, emails and tokens replaced; `404` for an unknown agent or team |
| `POST export/pack` | the same body | the zip of a pure team pack (`application/zip`), named `<id>-<version>.zip` |

`agents`, `export` and the two `export/pack` routes need an account allowed
to READ agents (`agents:read` or `agents:manage`), not to create them;
`ctx.agents.export` (permission `agents:export`) checks it again, and gives
only the team and the routines the account sees.

The token is single-use, bound to the account that staged it, valid one hour,
and travels in a JSON body only. Five stagings per account at most.

## Team packs

A plugin of kind `team` ships a `timon-agent-import` v1 document. The
daemon serves it to a signed-in person allowed to create agents
(`GET /api/plugins/<id>/-/team`: `{ pluginId, version, sha256, document }`);
the assistant hands it to `pack/stage` (`src/pack.ts`), and from there it is
an import, with stricter rules (`PackRules` in `src/plan.ts`):

- routines are created switched off, whatever `enabledInSource` and
  `keepRoutinesActive` say;
- MCP servers: public `http` only, declared but not attached to the agent
  (off until the user turns one on); `stdio` is not created;
- skills: text only, `allowed-tools` removed (as for any import);
- `hints.cwd` is refused at stage; the choice's `cwd` and `project` are
  ignored: every agent is put on the target's project, whose folder is its;
- `hints.backend` / `hints.model`: shown as `suggestedBackend` /
  `suggestedModel`, never applied;
- secrets by name only, returned as `secretsToProvide` (preview and result);
- `roles` (task role → agent key): `preview.roles` lists each one with the
  agent it would go to and who holds it now; `apply` sets the ones
  `ImportOptions.roles` names, else all of them only when the project has no
  role at all, so a role is never replaced silently. A workspace target sets
  none; on a project the import did not register, `ctx.projects.setRole`
  refuses (a superadmin aside), so the preview says to set them by hand.
  The result lists the roles set in `pack.roles`;
- variables (`src/variables.ts`): `{{project.name}}`, `{{project.slug}}`,
  `{{team.name}}`, `{{agent.name}}`, replaced once at install in every text
  written (soul, instructions, directives, documents, skills, routine
  instructions, memories), in one pass: a value holding braces is not
  expanded again, and in pipeline prompts, where `{{agent.name}}` is the
  step's agent and `{{input.…}}` stays for the run. An unknown `{{…}}`
  stays and is named in the preview's warnings. A text that grows past its
  manifest limit (`TEXT_MAX` in `src/manifest.ts`) is cut to it, and the
  preview names the agent or pipeline and the field: apply never fails on it;
- `pipelines`: created with `ctx.pipelines.create` (permission
  `pipelines:write`) once the agents exist, steps on the agents their keys
  became, among every agent of the installation that still exists (an
  update leaving one out keeps its pipelines). Created in the person's
  request, they belong to that person (the daemon records the import as
  their creator), so the Pipelines page shows them. Their ids are kept on the
  installation (`pipelines` of the `pack-install:` record): an update
  replaces them, `packs/remove` deletes them, with `removeAgents` or
  without (no record would track them any more). `preview.pipelines` lists them; the result's `pack.pipelines`
  and each installation of `GET packs` give those created that still exist
  as `{ id, name }`, so a screen can open them.

The pack is the daemon's word: `pack/stage` refuses an id that is not an
active team pack `ctx.plugins.list()` shows the account, and takes its
version, author and label from there. `ImportOptions.target` says where it
goes: an existing `project`, a `new-project` (its folder, if any, chosen by
the user), or a `workspace` (a new project named after the installation, in
that workspace). `apply` needs it, plus `packSha256`, the digest the preview
showed: another one, or a pack updated since the preview, is a `409
archive_changed`, before the token is spent.

**Installations.** The first installation is made once: staging it again is
`409 already_installed`, so enabling the pack again creates nothing.
`installation: "new"` makes another one, in another project: installation
`n` names its agents `<pack id>-<n>.<key>` and keeps its import records under
the source app `pack:<id>:<n>:<owner hash>`, so two installations never meet,
nor two accounts' installations of the same number. A pack install matches
only the caller's own records, skills and servers, a superadmin's included:
it never updates another account's agents. A number is
never given again while an agent still carries it: after a removal that kept
its agents, the next installation takes the next number. Staging an
installation's number again is an update, on the project it was installed
in. Each installation is remembered in the plugin's store (`pack-install:`
keys: pack, version, author, number, account, project, target, SHA-256). A
project made for an installation stays if its agents then fail.

**Provenance.** Each agent's import record keeps the pack id, version,
author, label and installation it comes from (`pack` in `records.ts`).
`GET packs` lists every installation with its agents, so a card can say
"From <label> <version>", and `packs/remove` reaches exactly those agents.
Removing an installation keeps its agents by default; with `removeAgents`
they are moved to the agent trash (`ctx.agents.delete`, never purged), the
roles they held on a project the import registered are cleared
(`ctx.projects.setRole(…, null)`), and the installation is kept while one
could not be moved.

**What provenance does not prove.** The document reaches `pack/stage` from
the person's browser, and no plugin facade serves it to the agent import, so
`packSha256` only proves that `apply` installs the document the preview
showed, not that it is still the one the daemon serves.

**Requirement for the install screen.** To catch a pack changed on disk
after the preview (same version, another document), the client must fetch
`GET /api/plugins/<id>/-/team` again right before `apply` and send the
`sha256` of that answer as `packSha256`, never the one it kept from the
preview: the daemon then serves the new digest, it differs from the staged
document's, and `apply` answers `409 archive_changed`. A client that sends
the digest of the preview back installs what the preview showed, even if the
pack changed since. The plugin cannot check this on its own: no facade
serves it the pack's document.

The team assistant meets this requirement: `packApplyOptions`
(`src/team-state.ts`) calls the opener's `load` again right before `apply`
and sends that answer's `sha256`; a pack that cannot be read at that moment
refuses the apply, and the token stays for another try.

**Opening the team assistant.** The browser half reaches only its own routes
(`ctx.api`), so it cannot fetch another plugin's `-/team`, and no slot lets
it paint on the Plugins page. Whoever opens the assistant (the app: the first
enable of a pack, "Install in another project") dispatches a window event
with a loader:

```ts
window.dispatchEvent(new CustomEvent('timon:agent-import:add-team', {
  detail: {
    plugin: 'writing-team',            // the pack's plugin id
    label: 'Writing team',             // optional: the dialog's title
    installation: 'new',               // optional: as in `pack/stage`
    load: () => fetch('/api/ui/plugins/writing-team/-/team').then((r) => r.ok ? r.json() : Promise.reject(r.status)),
  },
}));
```

`ADD_TEAM_EVENT` and the `AddTeamRequest` type come from
`@timon-ai/plugin-agent-import/hooks`. The plugin listens for the whole of
its lifetime and keeps the last request; the assistant paints where the
plugin is painted, the Agents and Bots pages (`agents.toolbar`). From another
page, send the event, then move to `/agents` with client-side navigation: a
full page load drops the loader. The assistant: Where (an existing project,
a new project with its name and an existing folder, or a workspace named by
the user, which gets a project of its own) → Agents (the import's agent
card, without project or folder; one box for every agent's memories, its
default from `importMemoriesByDefault`) → Done (installed count, what is left
to do: secrets to add to the vault, MCP servers and routines created off to
turn on in the agent; "Show the team" opens
`/agents?project=<slug>`, the Agents page on the team's project). An update of an
installation skips Where. A first installation already made answers
`already_installed`: the assistant says so and offers "Install in another
project" (`installation: 'new'`), so enabling a pack again installs nothing.

"Add a team" in `agents.toolbar` is a two-entry menu. "Install a team pack
(.zip)" leads to the Plugins page's Team filter (`/plugins?t=team`): a pack
is a plugin, installed by the app's install sheet, which a plugin cannot open;
the app opens the assistant on the pack's first enable, when the account has
no installation of it yet (enabling it again opens nothing). "Teams already
installed" asks the app for the enabled team packs, which a plugin cannot
list, with a window event:

```ts
// The plugin, on the menu entry: cancelable, no detail.
const answered = !window.dispatchEvent(new Event('timon:agent-import:pick-team', { cancelable: true }));
if (!answered) navigate('/plugins?t=team');   // an app without the picker

// The app: answers, then opens the assistant for the chosen pack.
window.addEventListener('timon:agent-import:pick-team', (event) => {
  event.preventDefault();
  // …a picker of the active team packs; the chosen one is sent as an
  // `ADD_TEAM_EVENT` without `installation`.
});
```

`PICK_TEAM_EVENT` comes from `@timon-ai/plugin-agent-import/hooks`. The app
sends the chosen pack's request without `installation`: a pack installed
already answers `already_installed`, and the assistant offers "Install in
another project".

**Export as a team pack.** The export dialog has an "Agent archive / Team
pack" switch (archive by default). The pack side asks a name (its id is made
from it) and a version, the agents, and shows "What leaves this machine" from
`export/pack/preview`, asked again 400 ms after the last change: what always
goes, what never goes, and the memories, identity documents and secret names
switches. Only the switches the user touched are sent: the daemon answers the
defaults, memories from `exportMemoriesByDefault`. The button stays off until
the preview of the current choices is back.

The record names the daemon's id, version and author, not a proof of
the content: a signed-in person could label another document as a pack for
their own account. The pack rules apply to it all the same, and nothing
leaves that account.

**Only a person installs.** `pack/stage` and the `apply` of a pack's token
answer 403 unless the request is a signed-in person's (`ctx.caller()`): a
mission token or the daemon token of the CLI and the MCP servers may not, so
an agent can propose a team, never install one.

## The manifest: `timon-agent-import` v1

The archive holds `timon-agent-import.json` at its root (`manifest.ts`, zod,
every object strict). The engine reads nothing else: an adapter turns its
source into this format. Evolution rule: a new field is optional; a field
whose meaning changes bumps `version`. Everything in it is untrusted text:
stored for agents to read, never run, and a secret travels by NAME only.

`ImportOptions` (in `contract.ts`): `prefix` (instead of the source app's),
and per agent (`sourceRef`) `include`, `name`, `role`, `project`, `cwd`, the
boxes of `IMPORT_ELEMENTS` (`soul`, `memory`, `skills`, `mcp`, `routines`,
`team`) and `keepRoutinesActive`.

## What an import does, per agent

Through the plugin facades only (a team pack adds `ctx.plugins.list`, and
`ctx.projects.create` for its target): `ctx.skills.put` (text-only skills,
`allowed-tools` removed), `ctx.mcpServers.put` (public `http` only, no
secret), `ctx.agents.create` / `update` (skills, MCP servers, team),
`ctx.agents.docs.put('SOUL.md')`, `setAvatar`, `ctx.memory.rules.add` (scope
agent, 64 at most), `ctx.triggers.create` (one `schedule` trigger per routine,
cron and time zone from `schedule-map.ts`, its instruction passed `raw`),
`ctx.agents.teams` (one team per group).

- **Routines** are imported switched off. One on at the source stays on only
  when the user chose `keepRoutinesActive` for that agent (a switch on its
  card, off by default; the preview counts them in `activeRoutines`), and the
  operator approved the plugin to start tasks — otherwise it is switched off
  with a warning. An archive alone never schedules a task.

- **Names**: `<source>.<key>`; `import.<key>` when `<source>.` already names
  another writer's agents (Hermes Gateway); `-2`, `-3`… when a name is taken.
- **Rollback**: when a step fails, the agent and what was written for it are
  removed, the next agents go on. A created agent is purged
  (`ctx.agents.delete(name, { purge: true })`, API 15): nothing of it lands in
  the agent trash. A team made for it is removed too
  (`ctx.agents.teams.delete`). A failed **re-import** gives back the prompt,
  the identity documents it wrote (`SOUL.md` and the others), the text of the
  skills it rewrote and the agent's team. Not restored, because the facades
  do not read them: the directives, settings (role, project, folder, backend,
  model, memory scope), picture, checked skills and MCP servers, and the
  address of an MCP server it rewrote. The routines of the previous import are
  removed only once the new record is written.
- **Re-import**: the store maps `source app + sourceRef + account` to the
  agent, with the fingerprint of `SOUL.md` and `system-prompt.md`. Records of
  agents, skills and MCP servers carry the account that ran the import
  (`ownerUserId`): another account importing the same source gets its own
  agent (`-2`), skill and server, never an update of the first one's. A
  superadmin reaches any account's import (the oldest when several). A record
  written before the owner existed is nobody's: only a superadmin builds on it. The same source updates
  that agent (followed through a rename); an agent changed by hand since —
  a write by anybody else, or a document that no longer matches — is skipped,
  and the preview says so.
- Left out, and said in the preview: `stdio` and local MCP servers, skills
  with companion files or scripts, `once` routines, deliveries, history,
  secrets (names listed), what the caller's account may not write.

## Secrets in MCP servers

Whatever the source, an MCP server's address and command line pass through
`src/redact.ts` (the same code for the Hermes source and the preview): the
value of a secret goes, its name joins the list of secrets to enter again.

- **Address**: user info (refused), query parameters whose name or value
  looks like a secret (`token`, `key`, `secret`, `password`, `auth`,
  `session`, `sig`…: `SECRETISH`; or a value starting like a known
  credential, `?q=ghp_…`: `BARE_TOKEN`), a fragment that does (`#xoxb-…`,
  listed as `URL fragment token`), and path segments that start like a known credential
  (`sk-`, `ghp_`, `xoxb-`, `AKIA…`, `ya29.`: `BARE_TOKEN`, listed as
  `URL path token`). The server is created without them.
- **Command line** of a `stdio` server (never created, only shown): the
  program's name without its folder; the value of a secret-looking flag
  (`--api-key=<redacted>`, `--token <redacted>`), of a `NAME=value` whose name
  looks like a secret, and any argument that starts like a known credential.

**Known limit.** The masking reads names and prefixes, it does not guess: a
secret written as a bare positional argument with no known prefix
(`serve a1b2c3d4…`), or after a flag whose name says nothing
(`--workspace q9w8…`), or in a path segment without a known prefix, is shown
as it is in the preview's warning. Such a server is not created, and nothing
is stored from its command line; the test
`known limit: a secret with no telling flag…` (`agent-import-hermes.test.ts`)
pins this behaviour.

## Sources

The archive holds `timon-agent-import.json`, or another tool's export that a
source adapter (`src/sources/`) recognises. An adapter declares `detect` (the
files that identify it), `wants` (every file it reads) and `accepts`; the
engine reads the zip with its deny list and ceilings, hands the filtered tree
to `toManifest(tree)` — a pure function, no disk, no network — and validates
what comes back as any manifest. What the reader left out (secrets, links,
files too large) is added to the warnings.

- **An older export format** some tools wrote (in `src/sources/`,
  detected by its own manifest file at the root, `agents/<key>/…`), read
  silently under the « Grok Bot, Hermes or another agent » card; its errors
  say « agent export », and an export that names no app gives agents named
  `import.<key>`: name, title and description →
  `SOUL.md`; memories → agent rules; picture (PNG, JPEG, WebP, checked by its
  bytes); text-only skills (a skill with scripts or other files is listed,
  not imported); routines (`hourly`, `daily`, `weekdays`, `weekly`,
  `monthly`, `interval`, `custom`, `advanced` → `schedule-map`; `once`
  left out); Grok Bot groups (`channels`) → teams, their lead, instructions,
  routines and memories named in a warning; working files (`files/`) never
  read. Agents are named `<source app>.<key>` (`grok-bot.ada`). The format's
  own ceilings are not imposed. Written from the description of the format,
  none of its code.
- **Agent files (Markdown)** (`src/sources/markdown-agents.ts`): every `.md`
  of the zip whose YAML header holds `name` and `description` → one agent
  (`description` → `SOUL.md`, body → system prompt, `model` → `hints.model`
  unless `inherit`, inline `mcpServers` through `redact.ts`; a server named
  without its settings is listed). A `SKILL.md` is a skill file, not an agent:
  named in a warning, not imported. Any other `.md` passes without a word.
  Tool lists, permission mode, skills list, `maxTurns`, `hooks`, `memory`:
  named in a warning, never applied. Every other header field is dropped
  with its value; one whose name looks like a secret (`SECRETISH`) is named.
  `sourceRef` `markdown-agent:<name>`, so a renamed file updates the same
  agent. A file past 200,000 bytes, or a header past 65,536 characters, is
  left out with a warning.
- **Agent definitions (YAML)** (`src/sources/yaml-agents.ts`): one
  `agents.yaml` (`.yml`) at any depth, several refused; each top-level
  entry with a `role`, `goal` or `backstory` → one agent (key → `key` and
  title-cased name; `Role: …`, `Goal: …` and the backstory → `SOUL.md`;
  `llm` → `hints.model` when it is a name). `tools`, run-time placeholders
  (`{topic}`), and the tasks of the `tasks.yaml` beside it (by agent) are
  named in warnings, never imported. `sourceRef` `yaml-agent:<key>`. An
  agents file past 1 MiB, not UTF-8 or not plain YAML refuses the archive.

Both parse YAML with the core schema (no custom tag, no code), at most 100
aliases and 64 levels, and never pass on the parser's message (it may quote
a secret). Their agents are named `import.<key>`. The engine tries the
sources in order (`BUILTIN_SOURCES`): the older export format, YAML, then
Markdown, since a `.md` sits in almost any archive; an archive with no agent
file still gets the engine's general message. The assistant shows both as
cards taking a zip or a folder; the CLI needs nothing more (`timon agent
import <FILE>`).

**A picked folder** (`src/folder.ts`, `POST folder/stage`). Both adapters
declare `accepts: ['zip', 'dir']`. « Choose a folder » on their card sends
`PICK_FOLDER_EVENT` (`timon:agent-import:pick-folder`, cancelable, `detail:
{ respond(path | null) }`): a plugin cannot open the app's folder browser,
so the app answers it (`app/src/components/agent-import-folder-picker.tsx`,
mounted in the root layout) with the browser Settings and projects use, on
the machine the window drives. Not answered, the card says the browser is
not available and the zip way remains. The route answers a signed-in
superadmin only, like the file names of `GET /api/host/directories`: it
reads files of the daemon's disk wherever it is pointed. Any other account
gets `403` (`errors.folder.forbidden` on the card, whose hint says so) and
keeps the zip way. The route reads that folder with the
folder reader and the source's `wants` only: deny list (secrets, keys,
`.git`, `node_modules`), no link or junction followed below the folder, no
hard-linked file, the reader's depth, count and size ceilings. It keeps the
recognised files (an agent file with a name and a description; an
`agents.yaml` and the `tasks.yaml` beside it), zips them unchanged and
stages that zip like an upload: same token, SHA-256, preview and apply.
`folder` lists the recognised files and the passed-over ones with their
reason (`not-agent-file`, `skill-file`, `no-agents-file`, or the reader's
`SkipReason`), 200 of each at most (`more` counts the rest), relative paths
only; the assistant shows it above the preview, or under the error when
nothing was recognised. Only a person (`ctx.caller()` kind `person`, like
`pack/stage`): a mission token or the daemon token gets 403, so an agent
never points the import at the disk. The path comes from the person: an
absolute folder of the machine, read with that person's import rights, as
the folder browser already lists it to them.

## The `timon-export` skill

`skills/timon-export/SKILL.md` (Agent Skills format: front matter `name`,
`description`, then the body), written from scratch for Timon: no other
product's skill or code is read or reused. It tells
the agent of another tool how to find its agents (Hermes: the active
folder, `$HERMES_HOME` or the standard one, then the root that holds every
profile, as Hermes resolves it, so that a run from a named profile still
lists them all and keeps each one's name; a profile per agent; Grok Bot:
the Bots and groups it sees, or itself; any other tool: itself), to ask which
ones to export, to write `timon-agent-import.json` v1 with its fields and
ceilings, secrets by name only, then `timon-agents-<app>-<date>.zip` in the
Downloads folder (`.zip.part` then renamed), or attached to the conversation
when it works on a computer that is not the user's (Grok Bot).

- **Agents kept as files**: in a tool that keeps its agents as Markdown
  agent files or an `agents.yaml`, the skill finds the files the tool uses
  (a hidden `agents` folder of the project or of the home folder, written
  without naming any tool), lists them with their paths, asks which ones,
  and zips them unconverted in `timon-agent-files-<date>.zip` (YAML in a zip
  of its own: the engine reads one kind per zip), beside the manifest's zip.
  A secret value in a file is replaced by `<redacted>`, its name reported.
  The test holds that section to the naming rule and to the assistant's
  card and button labels.
- **Same identity as Hermes direct**: `source.app` `hermes`, `sourceRef`
  `profile:<name>`, key and name as `hermes/manifest.ts` makes them, so the
  card and the skill update the same agent. Grok Bot: `grok-bot`,
  `grok-bot:<id or key>`.
- **Shipped inside `lib/index.js`** (`src/export-skill.ts`, esbuild
  `--loader:.md=text`): an installed package carries `lib/` only. Served by
  `GET export-skill` to the accounts that may import; the card's « Download
  the export skill » and `timon agent export-skill [--out FILE]` read it there.
- **Kept honest by a test** (`agent-import-export-skill.test.ts`): the json
  block after `<!-- timon-export:example -->` passes `parseManifest` and
  `readManifestFromZip` as shipped, covers every object the skill asks for,
  and every schedule its table lists parses; the route test checks that
  `lib/index.js` serves the very bytes of `SKILL.md` (rebuild `lib/` after
  editing it).

## Hermes direct

`src/hermes/`: the daemon finds `~/.hermes` (Linux, macOS) or
`%LOCALAPPDATA%\hermes` (Windows) and its `profiles/<name>` by itself —
`HERMES_HOME`, which a service does not inherit, is not read — reads each
profile through the folder reader, and `hermesToManifest` (pure) builds the
manifest: one agent per profile (`default` → "Hermes"), `SOUL.md` without
its HTML comments, `memories/USER.md` / `MEMORY.md` split on `§` into
`preference` / `decision` rules, text skills under `skills/[category/]<name>/`
(not those of `.bundled_manifest`, not hidden folders), `cron/jobs.json` jobs
as routines (`script` / `no_agent` jobs skipped), `config.yaml` MCP servers
(http created, stdio shown with secrets redacted), model and deliveries as
labels, the NAMES of the `.env` variables (a narrow reading of its own: the
values are never decoded), history flagged as not imported.

In the assistant, `src/sources/hermes-client.tsx` occupies `agentimport.source`
like any adapter: it calls `GET hermes` (nothing painted when Hermes is not
found, or the call is refused), lists the profiles, all checked, and hands
`POST hermes/stage { profiles }` to `submitStaged('hermes', …)`; the preview
is the normal one. Its failures read `errors.hermes.*` (`failureOf('hermes/stage', …)`),
not the words of a sent archive. The CLI: `timon agent import --hermes
[profile…]` (`orchestrator/bin/cli-agent-transfer.mjs`), then the same
preview, question, `--yes` and `--json` as for a zip.

This is a stated exception: it reads the disk, which no third-party plugin
may do, so it cannot be rewritten as an unprivileged plugin until the SDK has
a hook for declared readable roots.

## What an export carries

`src/export.ts`, per agent: the system prompt, `directives`, the identity
documents (`docs`, `SOUL.md` kept verbatim on import), the active rules of
kind preference / decision / pitfall, the non-product skills (text), the MCP
servers — `http` with its address stripped of user info, query and fragment,
`stdio` by name only (no command or arguments), header and variable NAMES as
`secretNames` — the routines (cron, time zone, on/off), the picture, the team
(a group) and `hints` (`backend`, `model`, `role`, `project`, `cwd`, `main`).
`sourceRef` is `timon:<random id of this instance>:<name>`. The manifest is
checked by the import schema before it leaves; past 10 MiB it is rebuilt
without the pictures, then refused.

On import, a source `cwd` is used when it exists here; otherwise the preview
proposes `cwdSuggestion` (the source's trailing folders under this home) and
the agent has none until the user picks it. A backend or model missing here
is said (`backendMissing`, `modelMissing`) and left out; a setting Timon
refuses (directory outside every project, unknown project) falls back to the
defaults with a warning.

**Export as a team pack** (`buildPackExport`): the same reading, for people
who are not the user, so it carries less. The zip holds `package.json` (a
pure `kind: team` plugin, `apiVersion` 20, no permission, no code,
`team.manifest: team.json`, the label, description and author of the
request), `team.json` (the document) and a `README.md` that says the pack is
unsigned (`timon plugin sign` signs it). It passes admission and `timon
plugin check`.

- Never, and not a choice: the working folder, project and main seat of an
  agent; an absolute path, an email address or a credential-shaped token in
  any text (instructions, directives, documents, memories, skills, routines,
  team names, agent names, MCP server labels: `scrubText` in `redact.ts`
  puts `<path>`, `<email>`, `<redacted>`; a skill whose id it would change is
  left out); an MCP server that runs a program; the history; any id of this
  machine: an agent's `sourceRef` is `pack:<pack id>:<hash>` (of the pack
  id, this Timon's instance id and the agent's id), the same at each export
  of that pack, so an update of it finds the same agents, and unrelated
  between two packs.
- Only when asked (`include`, off by default; memories follow `exportMemoriesByDefault`): the memories, the identity
  documents other than `SOUL.md` (`USER.md`…), the secret names of the MCP
  servers.
- `export/pack/preview` builds the same files and answers what they hold,
  entry by entry and agent by agent, so the user sees what leaves this
  machine before the zip exists.

## Extending it

- **Source adapters** register a component in the list socket
  `agentimport.source` (`client.slots: ["agentimport.source"]`) and read
  `useAgentImport()` from `@timon-ai/plugin-agent-import/hooks` (bundle it,
  keep `react` external). `registerSource({ id, label, accepts, description?, action? })`
  lists the source as a card (a zip source gets its file button; `action:
  { label, run }` adds a button of its own, as the built-in card does for the
  export skill); a source
  that stages through its own route calls `submitStaged(id, stage)`, a zip
  picked elsewhere goes through `submitFile(id, file)`.
  A third-party adapter cannot hand a `toManifest` to the engine yet (TODO
  #808): it converts in the browser and calls `submitFile` with a zip of the
  manifest, as `examples/plugin-agent-import-source` does. Full contract:
  [Slots](../../public-docs/docs/plugins/slots.md), under `agentimport.source`.
- **Event** `agent-import:applied@1`: one per agent imported, with
  `sourceRef`, `agent`, `origin` and `sourceApp`.

## Build

`npm run build` (esbuild) writes `lib/`. `lib/` is committed: the daemon and
the tests load it as shipped.
