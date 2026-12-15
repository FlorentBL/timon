---
title: Kimi Code
sidebar_position: 13.25
---

Timon can run agents on **Kimi Code**, Moonshot's coding agent. It drives the `kimi` command over the Agent Client Protocol with the Kimi account Kimi Code is signed in to; Kimi Code keeps its own sign-in, and Timon never sees or stores it.

Kimi Code is not the **Kimi** backend. Kimi runs Claude Code on Moonshot's API with a `KIMI_API_KEY` from the Secrets page ([Add a provider](add-a-provider.md#ollama-cloud-kimi-and-glm-are-built-in)); Kimi Code runs Moonshot's own agent with your Kimi account. Both can be used side by side.

## Set it up

1. Install Kimi Code with its installer (`curl -fsSL https://code.kimi.ai/kimi-code/install.sh | bash`, or on Windows `irm https://code.kimi.ai/kimi-code/install.ps1 | iex` in PowerShell). Timon drives version **0.27.0 or later**; take the latest one (2.x). The installer is the recommended way: it needs no Node.js. Kimi Code is also on npm, with the Node.js version its package asks for (24.15 or later for 2.10.0):

   ```bash
   npm install -g @moonshot-ai/kimi-code
   ```

   An older Kimi Code updates itself with `kimi upgrade`.

   The **Install** button of the Kimi Code card, in the onboarding and in **Settings › AI models › Providers**, runs the installer for you. The older Python `kimi-cli` also installs a `kimi` command: Timon does not drive it. If you still have it, `kimi migrate` moves its settings to Kimi Code.

2. Sign in, in a terminal, under the OS account that runs Timon:

   ```bash
   kimi login
   ```

   It shows a code to enter on the Kimi website, then keeps the sign-in in Kimi Code's own `~/.kimi-code` folder. The **Sign in** button of the card copies the command with the path Timon found.

3. Restart Timon. **Kimi Code** then appears in the model selectors.

Timon looks for `kimi` on the service's PATH, in the npm folders, and in `~/.kimi-code/bin`, where the installer writes it. It checks that the program it found is Kimi Code and not the older `kimi-cli`.

If Kimi Code does not appear, run `timon doctor`: it tells you whether the `kimi` command was found. A command installed somewhere the service's PATH does not cover can be pinned: set `host.binaries.kimi` to its absolute path. If a mission stops with a sign-in message, run `kimi login` in a terminal on the machine that runs Timon, then send the message again. If a mission says Kimi Code is older than 0.27.0, update it (`kimi upgrade`, or its installer again) and send the message again.

## Which account is billed

Missions use the Kimi account Kimi Code is signed in to, within that account's Kimi Code plan. Timon holds no Moonshot key for Kimi Code, and adds no charge of its own. The account is yours, under the terms of Moonshot's service.

Timon turns off Kimi Code's automatic update while it drives it, so a running mission never has its program replaced under it. Update Kimi Code yourself with `kimi upgrade`.

## Models

Timon does not pick a model for Kimi Code: the default is Kimi Code's own. The model picker lists what your account offers, asked from Kimi Code and refreshed at most every 12 hours; opening it starts Kimi Code briefly, which leaves one empty session in its own history. A model change applies from the next session.

## What agents can do

Kimi Code is started with `kimi acp`, then set to the session mode of its own that matches the agent's permission mode:

| Permission mode | Kimi Code mode | What reaches Timon |
|---|---|---|
| **Plan** | `plan` | Nothing changes: Kimi Code analyses without editing files or running commands |
| **Default** | `default` (manual approvals) | Every file edit and every command |
| **Accept edits** | `default` (manual approvals) | Commands, and edits outside the project; edits inside the project go through |
| **Don't ask** | `default` (manual approvals) | Nothing: what the mode does not allow is refused |
| **Bypass permissions** | `yolo` | Nothing |

The meaning of `yolo` changed in Kimi Code 2. Before 2, it approves everything. From 2, it approves routine operations by itself and still asks before sensitive ones; in **Bypass permissions**, Timon allows them without a card. Kimi Code is never more permissive than the mode you chose.

**Auto** is not offered. Kimi Code 2's own `auto` (Never Ask in its documentation) runs everything, sensitive operations included, without a judge that blocks when in doubt. An agent set to Auto, or with no permission mode, runs in **Accept edits** ([Auto mode needs the CLI's own judge](agents.md#auto-mode-needs-the-clis-own-judge)).

What Kimi Code asks about appears as an **Allow / Deny** card, or is settled by Timon's permission mode without one, like on the other backends.

Replies stream into the chat and tool calls appear with their results. **Stop** in a chat ends the current turn and keeps the conversation; after a restart, the mission reopens its Kimi Code session. Timon's own tools (Kanban, questions, missions, memory) and the MCP servers configured for the agent reach Kimi Code.

## Plan usage

The LLM quotas widget and the strip under the chat composer show your Kimi Code plan: the share already used of its **5 h**, **weekly** and **monthly** limits, each with when it resets. A limit Kimi does not report for your plan is left out; one it reports without readable figures shows as unavailable.

To read it, Timon asks Kimi's usage service once, with the sign-in `kimi login` stored in `~/.kimi-code` (or the folder `KIMI_CODE_HOME` names), the same figures Kimi Code itself shows. Timon only reads that sign-in and never renews it: Kimi Code does, the next time it runs. Once the stored sign-in has expired, Kimi Code shows as not signed in until a mission or `kimi` runs again; run `kimi login` if it stays so. Both regions are supported: a sign-in to the global service (`kimi.ai`) is read from its own slot, as Kimi Code keeps it. A reading is reused for a minute; the widget's ↻ button asks again. An account the service has no plan figures for shows no gauge.

What the gauge does not show:

- **The end of your subscription.** Kimi's service does not give it; the monthly limit's reset is the closest date it reports.
- **Booster credits.** The prepaid balance Kimi spends once a limit is reached is not shown, and a limit at 100 % counts as reached even when credits are left.
- **The Kimi Code share of the monthly limit.** Only the monthly total is shown.

The context window of the current conversation is a separate gauge, filled from what Kimi Code reports during the session.

## Limitations

- **No live model switch.** A model change applies from the next session.
- **Plan usage not yet checked on a real account.** The gauge follows the answer the published Kimi Code 2.10.0 reads; an account whose service answers differently shows no figures until Timon is updated.
