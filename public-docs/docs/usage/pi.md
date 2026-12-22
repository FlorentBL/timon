---
title: Pi
sidebar_position: 13
---

Timon can run agents on **Pi** ([pi.dev](https://pi.dev/)), the token-frugal coding agent. Timon drives the `pi` command directly; no adapter is needed. Pi keeps its own sign-in and provider keys, and Timon never sees or stores them.

## Set it up

1. Install Pi, version **1.4.0 or later**, with its installer (`curl -fsSL https://pi.dev/install.sh | sh`, or on Windows `powershell -c "irm https://pi.dev/install.ps1 | iex"`) or with npm (Node.js 22.19 or later):

   ```bash
   npm install -g @earendil-works/pi-coding-agent
   ```

   On Windows, Pi runs its shell commands with **Git Bash**: install [Git for Windows](https://git-scm.com/download/win) if it is not there yet.

2. Sign in, in a terminal, under the OS account that runs Timon: start `pi`, then type `/login` and choose a provider (a subscription or an API key). You can also configure Pi's providers or keys as Pi's own documentation describes.

3. Restart Timon. **Pi** then appears in the model selectors.

If Pi does not appear, run `timon doctor`: it tells you whether the `pi` command was found. A command installed somewhere the service's PATH does not cover can be pinned: set `host.binaries.pi` to its absolute path. If a mission says Pi is older than 1.4.0, update it (`pi update`, or the npm command above) and send the message again; Timon does not need a restart.

The `pi-acp` adapter earlier versions of Timon needed is no longer used; you can uninstall it. Agents, tasks and conversations that ran on Pi keep working, and a conversation started through the adapter reopens with its history.

## Models

Timon does not pick a model for Pi: the default is Pi's own. Pi routes to several providers, so the model picker lists what your Pi setup offers, read from `pi --list-models` and refreshed at most every 12 hours. The context gauge takes each model's window from the `context` column of that list (Pi rounds it, `184.3K` for 184,320 tokens); a window you type for the model in **Settings → AI models → Providers** wins over it. You can switch model during a conversation, between two replies. Images you attach are sent when the selected model accepts them; otherwise the agent is told they were left out.

## What agents can do

Replies stream into the chat, with Pi's reasoning in its own block, and tool calls appear with their results. **Stop** in a chat ends the current turn and keeps the conversation; after a restart, the mission reopens its Pi session.

**Timon's own tools reach Pi**: the Kanban, questions, missions, memory and the other `timon` tools, plus the MCP servers configured for the agent (local commands and HTTP servers). Your own Pi extensions, skills and settings still apply in missions.

Pi starts with the [core Timon tools](agent-tools.md#using-timon-tools-with-a-small-context-window). When Pi opens more tools, Timon can continue automatically up to three times in one turn. You still get a single result.

### Permissions

Every tool call Pi makes goes through Timon first, and follows the agent's **permission mode**:

| Mode | What passes on its own | What asks you |
|---|---|---|
| `plan` | Reads, Timon's own tools and `timon` commands | Nothing: any edit or other command is refused |
| `acceptEdits` | Every command and edit that stays in the project: the working folder, the agent's extra folders with write access, the temporary folder | A write elsewhere, as an **Allow / Deny** card; a mission nobody watches is refused it at once |
| `bypassPermissions` | Everything | Nothing |

Tools you allowed or disallowed for the agent are respected in every mode, and a few commands are refused in every mode but `bypassPermissions` (`sudo`, shutting the machine down, restarting Timon). Bypass blocks no command: whoever picks it takes the risk. A refused call does not run: the agent is told why. A tool from an MCP server you added does not skip the card by describing itself as read-only.

## A lean agent for a local model

A small model on your own machine reads the whole prompt again on each mission, and that reading is most of the wait: with the usual prompt, a Qwen on a 32 GB Mac took 80 seconds before its first word. Setting `"prompt_mode": "bare"` in an agent's configuration (`PATCH /api/agents/<name>/config`) cuts it to a few seconds:

- the agent is sent its own `system-prompt.md` and three lines that say it runs in Timon, how to open more tools (`tool_list`, `tool_get`) and where the documentation is (`docs_search`, `docs_read`); no preamble, global instructions, identity, role, skills or memory;
- Timon's own tools are the few it needs (documentation, closing a task, a message, a notification), the others are opened on demand;
- the built-in browser is left out, and Pi does not add the skills, prompt templates or `AGENTS.md` files it finds on the machine.

The same mode is a switch, **Local LLM mode**, in the LLM tab of the agent editor (a new agent that picks Pi starts with it on). What it keeps on depends on your machine, in **Settings → Local LLM**:

| Memory profile | For | Timon tools opened from the start | Browser | Forms | Pi's own context files | Titles |
|---|---|---|---|---|---|---|
| `compact` (default) | 32 GB | none (open them on demand) | off | off | off | off |
| `balanced` | 64 GB | to-do, agents, documentation, interface | off | on | off | off |
| `wide` | 128 GB and more | most families, including Kanban, missions, projects, memory, skills | on | on | on | on |

Each lever can be forced whatever the profile says; **Timon tools at start** takes `none`, `few`, `many` or `all`. The profile is read when a mission starts, so a change applies to the next one.

How to declare a local model and size the profile against its context window: [Run a local model](local-llm.md).

Write the few lines the agent needs in its `system-prompt.md`. An agent that needs the browser stays on the usual prompt. Absent or `"full"` keeps it. For one mission only, `timon spawn --preamble minimal` or `none` shortens the preamble without changing the agent.

## Limitations

- **Not yet tried with a tester's own provider.** Timon was checked against a real Pi with a scripted stand-in for the model provider, not with a real subscription or API key, so a first mission may still fail. Report what you see.
- **Conversation titles come from another backend.** With Pi as the only backend, conversations keep their default title.
- **No web tools in background jobs.** When Timon summarizes a conversation or runs Dreaming on Pi, Pi gets no tool at all: it answers from the text alone.
- **No quota gauge.** Timon does not display your remaining usage.
- **An MCP server's confirmation requests are declined.** When a server asks you to confirm an action (before sending a mail or trashing a file, for example), Pi answers no for you: the tool call ends at once with a refusal the agent reads, instead of waiting.
- **Auto mode is Accept edits.** Auto hands each action to the CLI's own judge, and Pi has none: a Pi agent set to Auto, or given no mode, runs in **Accept edits**, and new Pi agents start there.
