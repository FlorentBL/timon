---
title: Import agents
sidebar_position: 2.2
---

Bring the agents you already have elsewhere into Timon: from **Grok Bot**, **Hermes** or another agent tool through Timon's export skill, or from **another Timon**. You always see what will be created before anything is written.

## Open the import

- **Agents** page, in its **+** menu (or the foot of the **TIMs** list): **Import agents**.
- **Settings › Agent import**.
- During the first-run setup, at the agent step: **I already have agents elsewhere: import them**.

The import is a plugin that ships with Timon, on by default. If you do not see it, check that **Agent import** is on in **Marketplace**.

## Choose a source

| Card | What to pick |
|---|---|
| **Hermes on the machine running Timon** | Nothing to export: tick the Hermes profiles to bring over, then **Import from Hermes**. Shown only when Timon finds Hermes on its machine. |
| **Timon agent archive (.zip)** | A `.zip` downloaded through **Export** in an agent's menu or the **+** menu of the **Agents** page, or written with `timon agent export`. See [Copy agents to another Timon](agents.md#copy-agents-to-another-timon). |
| **Grok Bot, Hermes or another agent** | The `.zip` that Timon's export skill writes in the other tool. Make it first, as below, then pick it here. |
| **Agent files (Markdown)** | **Choose a folder** that holds agent files, or a `.zip` of it: one `.md` per agent with a header (`name`, `description`) and its instructions below. See [Agents kept as files](#agents-kept-as-files). |
| **Agent definitions (YAML)** | **Choose a folder** that holds `agents.yaml` (one entry per agent: `role`, `goal`, `backstory`), and `tasks.yaml` if there is one, or a `.zip` of it. See [Agents kept as files](#agents-kept-as-files). |

### Get the export from Grok Bot or Hermes

Hermes on the machine running Timon needs none of this: use its card above. For Grok Bot, or Hermes on another machine: they do not export agents on their own, so Timon gives them a skill, `timon-export`, that does: it finds your agents, asks which ones to export, and writes one `timon-agents-<tool>-<date>.zip`. It never puts a secret value in the archive, only the names of the secrets.

1. Get the skill: **Copy the export skill** on the **Grok Bot, Hermes or another agent** card puts its text on your clipboard. From a terminal, you can write it to a file instead:

   ```bash
   timon agent export-skill --out SKILL.md
   ```

2. Paste it to the other tool and ask it to save it as a skill named `timon-export`:
   - **Hermes**: paste it in a conversation, or save it yourself in the folder of the profile you use (see **Hermes** below).
   - **Grok Bot**: paste it in a message to the Bot, or attach `SKILL.md` (see **Grok Bot (desktop)** below).
   - **Another agent tool**: add it as a skill if the tool has skills, otherwise paste it in the conversation.
3. Ask: *Export my agents for Timon*. Hermes saves the zip in your Downloads folder. Grok Bot works on a computer of its own: it attaches the zip to the conversation, download it from there.

Each Hermes profile becomes one agent, each Grok Bot Bot one agent, and each Grok Bot group a team. If a Grok Bot Bot can only export itself, ask each Bot in turn: you can import several archives one after the other.

**Grok Bot (desktop).** In Timon, choose **Copy the export skill**. Open the Bot you want to export, paste the instructions or attach `SKILL.md`, and ask: *Follow these instructions to export my agents for Timon. Ask me which agents to include, then attach the finished ZIP here.* To reuse the instructions, ask the Bot to save them as a private skill named `timon-export`. When the ZIP appears, hover over its message and choose **… › Download**. Select the ZIP in Timon and check the preview. If the Bot can only export itself, repeat with your other Bots. If it can only return text, ask for the complete export JSON, save it locally as `timon-agent-import.json` and zip that file at the top level of the archive.

**Hermes.** If Timon detects Hermes on the same machine, select the profiles under **Hermes on the machine running Timon**. On another machine, save the skill in the Hermes root (`~/.hermes` on Linux and macOS, `%LOCALAPPDATA%\hermes` on Windows): `skills/timon-export/SKILL.md` for the default profile, `profiles/work/skills/timon-export/SKILL.md` for a named profile such as `work`, then open that profile. If `HERMES_HOME` points to the profile's own folder, put it in `skills/timon-export/SKILL.md` inside that folder. Ask *Export my agents for Timon*, select the profiles to include, and bring the ZIP from that machine's Downloads folder to Timon. Run from any profile, the skill lists them all and keeps each one's name: importing a profile again, by ZIP or by the Hermes card, updates the same agent.

An archive is 50 MiB at most. Plugins can add more sources to this list.

### Agents kept as files

Some tools keep each agent as a plain file. On the matching card, **Choose a folder** opens the folder browser of the machine running Timon: pick the folder that holds the files, or the project they belong to. You can also zip that folder and pick the zip with **Choose a .zip file**.

**Who can choose a folder.** Reading a folder of the computer running Timon is reserved to an administrator of this Timon, as listing its files in the folder browser is. Any other account that may create agents is refused with that reason: zip the folder on your side and pick the zip instead.

**Where to look.** Agent files are often in a hidden folder named `agents`, inside your project or inside your home folder. Pick the project, or that `agents` folder; turn on **Hidden folders** in the browser to see a hidden one.

After you pick a folder, the assistant lists the files it **recognised** and those it **passed over**, with why (no agent header, a skill rather than an agent, a link, a secret file…), so a wrong folder shows at once. When it recognises nothing, it says what it looked for: pick another folder.

Timon reads only that folder and its sub-folders, and in them only the files of the card: the `.md` files, or `agents.yaml` and `tasks.yaml`. It never follows a link out of the folder, never reads a secret file (`.env`, keys) nor a tool folder (`.git`, `node_modules`), never runs anything, and refuses a folder too large to be a set of agents (a whole disk). It names the agents `import.<name>`. Importing the same files again updates the same agents.

The export skill can also gather these files for you: in a tool that keeps its agents as files, it lists them, asks which ones to bring, and zips them as they are, next to its usual archive, with the name of each secret and never its value. Pick that zip on the matching card.

**Agent files (Markdown).** Each `.md` whose header holds a `name` and a `description` becomes an agent; a skill file (`SKILL.md`) is named in a warning and left out; any other `.md` (a README, notes) is passed over.

```markdown
---
name: code-reviewer
description: Reviews pull requests for correctness and security.
model: large-model
---

You are a careful code reviewer. Read the whole diff before commenting.
```

- `description` becomes its identity (`SOUL.md`), the text below the header its system prompt.
- `model` is shown in the preview, as for any source.
- MCP servers written in the header come over like the others: reached over HTTP, without their keys.
- Not imported, and named in the preview: the lists of allowed or denied tools, the permission mode, the skills list (it names the other tool's skills), turn limits, hooks and memory settings. A header setting whose name looks like a secret is named, its value never read.

**Agent definitions (YAML).** Each top-level entry of `agents.yaml` with a `role`, a `goal` or a `backstory` becomes an agent, named after its key (`market_researcher` → **Market Researcher**).

```yaml
market_researcher:
  role: Senior market researcher
  goal: Find the five main trends about {topic}
  backstory: You have read industry reports for ten years.
  llm: provider/large-model
```

- Role, goal and backstory become its identity (`SOUL.md`); `llm` is shown as its model.
- A placeholder such as `{topic}`, filled in when the other tool runs, stays in the text as it is.
- Not imported, and named in the preview: the tools (code of the other tool), and the tasks of `tasks.yaml`, listed under the agent that runs them. You can make a pipeline for them on the **Pipelines** page.

### Hermes on the same machine

When Hermes is installed on the computer that runs Timon, this is the simplest way: Timon reads Hermes' own folder (`~/.hermes` on Linux and macOS, `%LOCALAPPDATA%\hermes` on Windows) and lists its profiles, all ticked. Untick the ones you want to leave, then **Import from Hermes**: the preview opens as for an archive.

- The card reads the machine where **Timon** runs, which may not be the one your browser is on. Hermes on another computer: make an archive there and pick it here.
- A Hermes folder moved with `HERMES_HOME` is not looked for: Timon runs as a service, which does not see that setting.
- Each profile becomes one agent: `hermes.default` for the main one, `hermes.<profile>` for the others. It brings its `SOUL.md`, its memories, its text-only skills, its scheduled jobs (switched off), and its MCP servers reached over HTTP. The model it used and its `.env` keys are listed by name, never their values.
- From a terminal: `timon agent import --hermes` (see [below](#from-a-terminal)).

## Check the preview

For each agent found, the preview shows what will happen (**create**, **update** or **skip**) and lets you:

- leave the agent out;
- change its name;
- pick its role (**Research** by default), its project (from the list of this Timon's projects) and its working folder;
- untick what it brings: **Identity (SOUL)**, **Memory**, **Skills**, **MCP servers**, **Routines**, **Team**. Each box shows how many items would be written;
- keep its routines active. Routines are imported **switched off** unless you turn on **Keep active the routines that run at the source** on the agent's card: an active routine starts tasks on its own, so check them first.

Warnings under each agent list what will not come over and why. After a change, the preview is refreshed before **Import** becomes available. Nothing is written until you confirm. The result then lists each agent: imported, updated or failed. A failed agent leaves nothing behind, and the others are still imported.

## What comes over

| From | Becomes in Timon |
|---|---|
| Name, title, description | The agent and its identity (`SOUL.md`) |
| Instructions | Its system prompt |
| Memories | Memory rules of the agent (64 at most) |
| Picture (PNG, JPEG, WebP) | Its picture |
| Skills made of text only | Skills attached to the agent |
| Routines: hourly, daily, weekdays, weekly, monthly, every N minutes, custom | Scheduled routines with the source's time zone, switched off unless you keep them active |
| MCP servers reached over HTTP | MCP servers attached to the agent, without their keys |
| Grok Bot groups | Teams with the same members |

Agents are named after the tool they come from: `grok-bot.ada`, `hermes.coder`, `timon.researcher`. When agents the import did not create already use that prefix, the import uses `import.` instead. A name already taken gets `-2`, `-3`…

Importing the same export again **updates** the agents it created, even if you renamed them since. From another Timon, a new export of an agent updates its copy too, even if the agent was renamed on that Timon in between. An agent you changed by hand in the meantime is skipped, and the preview says so. Another account importing the same export gets agents of its own: it never updates yours.

## What stays behind

- **Secret values.** API keys, tokens and passwords never travel. The preview lists their **names** so you can enter them again in the vault. A key found in an MCP server's address is removed from it, and masked in the preview.
- **Conversation history** and sessions.
- **Working files** of the other tool.
- **Deliveries** to Telegram, Discord or other platforms: connect them again in Timon if you need them.
- **MCP servers that run a command** on the machine: shown, not created. Add them by hand if you trust them.
- **Skills that carry scripts or extra files:** listed, not imported.
- **One-off routines** (run once at a date).
- For a Grok Bot group: its lead, instructions, routines and memories. A Timon team holds a name, members and a colour.

What your account may not write (skills, MCP servers, routines) is left out as well, and the preview says which.

## Add a team

A team pack is a plugin that brings a whole team of agents. The **+** menu of the **Agents** page has two entries for it: **Install a team pack (.zip)** opens **Marketplace** with the **Team** filter, where **Install** takes the file; **Teams already installed** lists the team packs turned on, and opens the assistant for the one you pick. Before you install a pack, its sheet names each agent's skills, MCP servers and routines, the project roles it fills and the pipelines it ships.

When you turn a team pack on for the first time, its assistant opens on the **Agents** page, in three steps:

1. **Where**: an existing project, a new project (its name, and a folder that already exists on this machine if you want one), or a workspace you name. The agents' names get the pack's prefix, so two installations of the same pack never collide. When the pack names project roles (who codes, who reviews…), a new project gets them while **Set the project's roles from the pack** stays ticked; an existing project or a workspace gets none, and the assistant says so.
2. **Agents**: rename each agent, change its role (the pack proposes one), leave an agent or one of its parts out. One box brings or leaves every agent's memories; it starts as **Settings › Agent import › Import memories by default** says. MCP servers and routines are created **switched off**. A `{{…}}` the pack writes that Timon does not fill is named here and left as written.
3. **Done**: how many agents were installed, the roles set, the pipelines created (legacy templates, which [Kanban pipelines](kanban.md#custom-pipelines) replace: they are yours, on your **Pipelines (legacy)** page; they run only when you run them, **Open** shows each one), and what is left to do: the secrets to add to the vault, the MCP servers and routines to turn on in each agent once you have read them. **Show the team** opens the Agents page on the team's project.

Turning the pack on again installs nothing and opens nothing. An unsigned pack that holds only its team loads without developer mode, under an **Unsigned** badge; one that also brings code (a page, for instance) loads only in [developer mode](plugins-gallery.md#developer-mode-load-unsigned-plugins), and until then its assistant cannot open. To write a pack of your own, see [Team pack](../plugins/team.md).

### Install it in another project

Pick the pack in **Teams already installed** (the assistant says the team is already there and offers **Install in another project**), or use **Install in another project** on the **Settings** tab of the pack's page in **Marketplace**. Each installation gets its own number and its own name prefix (`team-writing`, `team-writing-2`…), so its agents never meet another installation's. The same tab lists every project it is installed in, with its pipelines and **Show** to open the team there. An agent made by a pack says, on its card, **From** the pack and its version.

### Update a team

Updating the pack in **Marketplace** changes no agent: what is installed stays as it is until you apply the new version yourself. From a terminal, `timon team install` with the installation's number shows the preview again, each agent marked **create**, **update** or **skip**, and asks before writing anything:

```bash
timon team list team-writing
timon team install team-writing --project blog --installation 1
```

An agent you changed by hand since the installation is skipped, as for any import, and the preview says so.

### Remove a team

On the **Settings** tab of the pack's page in **Marketplace**, **Remove…** next to an installation removes it. Its agents stay, with their memories and conversations, unless you tick **Also remove the agents created by this pack**: they then go to the agent trash, where you can restore them, and on a project the pack created, the roles they held are cleared. The installation's pipelines are deleted either way. Removing the plugin itself leaves the agents too. From a terminal: `timon team remove team-writing --installation 1`, with `--remove-agents` to move them to the trash.

### From a terminal

```bash
timon team install team-writing --new-project blog --name "Blog"
timon team install team-writing --workspace Writing --new
```

`--project`, `--new-project` or `--workspace` says where the team goes; `--new` makes another installation; `--memories` or `--no-memories` overrides the memory setting; `--yes` installs without asking. The roles the pack names are set on a project the agent import created that has no role yet (a `--new-project`, for instance), never on a workspace. It needs a person's credential: an agent's mission cannot install a team. See the [CLI reference](cli-reference.md).

### Export agents as a team pack

In the **Export** dialog of the Agents page, switch **Agent archive** to **Team pack**. Give the pack a name and a version, pick the agents, and check **What leaves this machine**: working folders, absolute paths and the conversation history never leave; memories (default from **Settings › Agent import**), identity documents other than `SOUL.md` and secret names are switches, off unless you turn them on; the project roles the agents hold and the pipelines team packs created for them are switches too, on by default. Secret values never leave. **Export N agents as a pack** downloads a `.zip` that installs like a plugin; it is unsigned, sign it with `timon plugin sign` before you share it widely. From a terminal: `timon agent export --pack`, which always carries the roles and pipelines, with `--dry-run` to list what would leave without writing anything ([Team pack](../plugins/team.md#export-agents-as-a-pack)).

### Memory settings

Two switches under **Settings › Agent import** decide where the memory boxes start:

- **Import memories by default** (on): the memories box of an import or of a team's assistant starts ticked.
- **Include memories in a team pack export by default** (off): the memories switch of a team pack export starts off.

Each box can still be changed for one import or one export.

## From a terminal

The same import runs from the command line. It accepts an archive from another Timon, one made by the export skill, or a zip of [agent files](#agents-kept-as-files):

```bash
timon agent import timon-agents-hermes-2026-11-03.zip
timon agent import agents.zip --yes --prefix acme
```

Hermes installed on the machine running Timon needs no archive: `--hermes` reads all its profiles, or only those you name.

```bash
timon agent import --hermes
timon agent import --hermes default coder --yes
```

It shows the preview, then asks before writing anything. `--yes` imports without asking (for a script), `--accept-cwd` takes the proposed working folders, `--prefix` replaces the source's name prefix, and `--json` prints the result as JSON. Without `--yes` and without a terminal to answer in, nothing is imported. `timon agent export` writes the archive another Timon imports, `timon agent export-skill` prints the export skill: see [Copy agents to another Timon](agents.md#copy-agents-to-another-timon) and the [CLI reference](cli-reference.md).

Routines switched on at the source arrive **switched off** here too, and the preview counts them for each agent. To keep them on, say so: `--keep-routines` for every agent, or `--keep-routines-for` with the names the preview shows, separated by commas.

```bash
timon agent import agents.zip --keep-routines
timon agent import --hermes --keep-routines-for default,coder
```

## Who can import

Importing needs an account that can create agents. Attaching skills, MCP servers and routines also needs the matching rights; without them the agent is created and the preview says what was left out. Choosing a folder is for a person signed in to the app: an agent cannot point the import at a folder of the machine.
