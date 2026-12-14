---
title: GitHub Copilot
sidebar_position: 10
---

Timon can run agents on a **GitHub Copilot** subscription, personal or provided by your company. It drives the official GitHub Copilot CLI, which keeps your GitHub sign-in: Timon never sees or stores your GitHub token.

## Set it up

1. Make sure your GitHub account has a Copilot seat, and that your organisation allows **Copilot CLI** in its Copilot policies.
2. Install the CLI:

   ```bash
   npm install -g @github/copilot
   ```

3. Sign in, under the same OS account that runs Timon:

   ```bash
   copilot login
   ```

4. Restart Timon. **GitHub Copilot** then appears in the model selectors, with the GitHub logo.

On Windows, `winget install GitHub.Copilot` works too.

To update the CLI, use **Update** on its card in Settings › AI models, or run `copilot update` in a terminal. On every system, the card runs `copilot update` whenever the CLI is already installed, whichever way it was installed (npm, nvm, Volta, Homebrew, WinGet or the install script), on the copy the card shows: the path pinned in `host.binaries.copilot` when there is one, otherwise the copy Timon detects. If the CLI sits in a folder your account cannot write to (installed with `sudo`, for instance), the update fails with a permission error: update it the way you installed it.

If Copilot does not appear, run `timon doctor`: it tells you whether the `copilot` binary was found. Besides the service's PATH, Timon looks in the global npm folder: on Windows including a custom `npm config set prefix`, plus the WinGet links and packages folders; on macOS and Linux `~/.npm-global`, nvm and Volta, plus Homebrew and `~/.local/bin` (a custom npm prefix there is found only when it is on the service's PATH). If the CLI lives somewhere else, set `host.binaries.copilot` to its absolute path.

## Models

The models offered are the ones **your account may use**: an organisation decides which GPT, Claude or Gemini models its members reach. Timon asks the Copilot CLI for that list and refreshes it regularly. Until the first answer, or when the CLI cannot answer (signed out, no seat), it offers the models GitHub documents for the CLI.

The default model is **auto**, which lets Copilot choose among the models you are allowed. Each prompt Timon sends counts against your Copilot premium requests, like a prompt typed in the CLI. The LLM quotas widget and the strip under the chat composer show the share of your monthly premium requests already used and when the allowance resets, as reported by the Copilot CLI; on a plan without a limit, no gauge is shown.

Timon never switches a mission to Copilot on its own when another backend runs out of quota. It only runs on Copilot when you, or an agent's settings, choose it.

## What agents can do

Copilot fixes an agent's rights when the turn starts, from what its permission mode allows. There is no Allow / Deny card on Copilot: anything outside it is refused on the spot. An agent can still ask you a question through the Timon tools.

| Agent permission mode | On Copilot |
|---|---|
| `plan` | Reads files and uses the Timon tools. It can neither write files, run commands nor fetch web pages. |
| `auto` | Copilot's own **assisted approval** decides. The agent reads and writes the project and runs the commands of the list below without a review; any other command, a file outside its folders and a web page go to Copilot's safety review, which allows what it judges safe and refuses the rest, telling the agent why so it can try another way. Requires Copilot CLI 1.0.104 or later. [Timon's mission isolation](mission-isolation.md) still holds writes to the project where it applies. |
| `default`, `acceptEdits` | Reads and writes files inside the project folder, uses the MCP servers configured for the agent, and runs a fixed list of commands: the `timon` commands a mission needs (tasks, messages, notifications, delegation, memory rules), everyday `git` commands (`status`, `diff`, `log`, `show`, `add`, `commit`, `branch`…) and commands that only read (`ls`, `cat`, `grep`, `head`…). No other command, no generic shell, no web access. |
| `bypassPermissions` (`danger-full-access`) | Copilot allows tools, web addresses and paths outside the working folder without asking. [Timon's mission isolation](mission-isolation.md#missions-in-full-access) still keeps Timon's own files from it where active. Choose this mode only for an agent you trust with your whole machine. |

In `default` and `acceptEdits`, an agent also gets the commands it is explicitly allowed in Timon: the agent's own allowed tools, those of its skills, and those of its task type (a coding task may run `npm run` and `npx tsc`, for instance). Such a command runs your project's scripts, which the agent itself may have edited. A shell, an interpreter (`bash`, `node`, `python`…) or a bare package runner (`npx`, `npm`) is never granted this way, `git` is limited to its usual subcommands, and `timon` to the commands a mission needs: a grant never opens `timon service`, `timon update`, `timon plugin` or the other commands that administer Timon itself.

### When a command is refused

In `default` and `acceptEdits`, a command outside the list shows in the chat as **Refused: this is outside what the agent may do on Copilot**, followed by the Copilot CLI's own sentence: "Permission denied because no interactive user response was available. Retry in an interactive session…". That interactive session is the Copilot CLI's own terminal, not something Timon offers: nobody is asked, and retrying the same command fails again. When a retry does succeed, the agent simply took another route, one the list allows (reading a file with its file tool instead of `node -e`, for instance). It was never a confirmation you skipped.

Agents on Copilot are told this, and pick an allowed command or report which one was refused. To let an agent run a command it needs, add it under **Allowed tools** in the agent's settings (Permissions), in the form `Bash(<command>:*)`: `Bash(npm test:*)`, `Bash(make test:*)`. The rules above still apply: a shell, an interpreter or a bare package runner is never granted that way. To let Copilot judge the commands outside the list, run the agent in `auto`; for an agent you trust with your whole machine, `bypassPermissions` lifts every limit.

### Auto mode and assisted approval

In `auto`, Copilot's safety review looks at each command, file and web page outside the list before it runs. Each review is a separate small request to Copilot, counted against your AI credits as GitHub describes in [Allowing safe commands](https://docs.github.com/en/copilot/concepts/customizations/allowing-safe-commands). Nobody is asked during a mission: what the review does not judge safe is refused, and the agent reads the reason. Like any model, the review can be wrong, which is why the forbidden commands below and Timon's mission isolation stay in place.

**Auto** is only offered when the Copilot CLI is recent enough to have assisted approval (1.0.104 or later). With an older CLI, Timon offers the other modes only: update the CLI from its card in Settings › AI models, and **Auto** comes back within a few minutes. An agent already set to `auto` runs as `plan` until then. If your organisation turns assisted approval off, the Copilot CLI only warns about it: an agent in `auto` then keeps the list of `default`, and nothing outside it runs.

A few commands stay forbidden in every mode but `bypassPermissions`, `auto` included: `sudo`, `shutdown`, `reboot`, `mkfs`, recursive deletion of `/` or `~`, and stopping, restarting, installing, uninstalling or updating the Timon service (`systemctl`, `timon service`, `timon update`, `timon app restart`, `timon daemon`).

## Limitations

- **Organisation policy on MCP servers.** Some organisations forbid third-party MCP servers in Copilot. Timon's tools (Kanban, questions, missions) then do not reach the agent. It can still use the `timon` command-line tool from its shell.
- **No live model switch.** A model change applies from the next turn.
- **One turn at a time.** Each turn starts the CLI again and resumes the same Copilot session, so the conversation keeps its context.

## When Copilot does not answer

If the agent shows "thinking" and then nothing, Timon now ends the turn with a line in the chat: the backend stopped without answering, its exit code and the end of what it wrote. The usual causes are a Copilot CLI that is not signed in (run `copilot login`, or `/login` inside `copilot`, in a terminal on the machine that runs Timon) and an organisation policy that denies the CLI ("Access denied by policy settings", which an administrator of your GitHub organisation must lift). Switching the agent to another backend in its settings confirms that the rest of Timon is fine.
