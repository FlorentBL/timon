---
title: Mission isolation
---

A mission is a coding CLI that Timon starts on your computer, under your own operating-system account. Without anything more, it could read every file you can read, including Timon's own data folder: the operator token, the key of the secrets vault, the database. Where the operating system allows it, Timon therefore starts each mission inside a **fence** that the operating system itself enforces, around the CLI and every program it starts.

## What each system gets

| System | Missions are fenced | What it means |
| --- | --- | --- |
| Linux, kernel 6.12 or later, with Landlock | Yes | Full fence. |
| Linux, kernel 5.19 to 6.11, with Landlock | Yes, partly | Full fence, except that a mission can send signals to your other programs (stop them, for example). From 5.19 to 6.1, it can also empty a file it cannot read: it cannot read the content, but it can destroy it. |
| macOS | Yes | Full fence, except the system services listed below. |
| Linux without Landlock (kernel older than 5.19, or Landlock turned off in the kernel), with unprivileged user namespaces | Yes | The fence is built with Linux namespaces instead: Timon's private files are hidden and your home folder is read-only. |
| Linux with neither Landlock nor unprivileged user namespaces | No | Timon refuses missions, even in Automatic mode (see below). |
| Windows | No | A mission can read Timon's private files. |

Most current Linux distributions ship a kernel with Landlock turned on. `timon doctor` and **Settings › Security** say which case applies to your computer, and why when missions are not fenced.

On Linux, the fence is applied by a small launcher that ships with Timon and runs on any 64-bit x86 or ARM processor. If `timon doctor` or the Security tab says the fence launcher **is not compatible with this processor**, your Timon version shipped a launcher built for newer processors (some packages needed AVX2): the package is not damaged, and reinstalling the same version changes nothing. Update Timon. Until then, missions follow the mode: **Automatic** starts them unfenced, **Required** refuses them.

## What the fence does

Inside the fence, a mission:

- cannot read or change Timon's private files: tokens and keys, the database, the configuration file, licences, browser profiles, the accounts of other backends, and the folders of other agents and missions. It keeps what it needs: its working folder and its repository, its own agent's memory, the skills, and its own temporary folder. In the desktop app, it can also read and run the files of the Timon version that is running, which start Timon's tools in the mission, but never change them. A mission on an agent installed from the ACP registry can read and run that agent's installed version, and no other agent's, but never change it;
- cannot read your SSH and GPG keys, your AWS and Google Cloud credentials, or the sign-in of the other coding CLIs: only the backend it runs on is visible to it. A CLI installed inside one of those folders, like Codex installed by OpenAI's script under `~/.codex/packages`, still starts: the mission can read and run the installed program, never change it, and the sign-in next to it stays out of reach;
- can read the rest of your home folder, but not write it, except a few folders you add yourself (see [Exceptions](#exceptions)). A mission therefore cannot change your shell profile, your git settings or the programs your account runs at sign-in;
- cannot open Unix sockets: Docker, `ssh-agent` (so no `git push` over SSH from a mission), the desktop session bus and the display server are out of its reach, because each of them would run what the mission asks for outside the fence. On Linux the session bus is also the way to the system keychain, so a CLI that keeps its sign-in only there finds none in a mission: Antigravity is signed in with a command that saves its sign-in in its own folder instead ([Antigravity](antigravity.md#set-it-up)). Hermes reaches its own background process through one, so it does not answer in a fenced mission ([Hermes](hermes.md#limitations)). An exception opens them for one agent or project;
- keeps the network: the internet, your local network and Timon's own interface, where it acts with the permissions of the account that started it.

This is the fence of a mission in every permission mode but **Bypass**. A mission in full access gets a looser one, described in [Missions in full access](#missions-in-full-access).

When `workspacesRoot` is not set, the agents created during setup without a project folder work in `~/.timon/workspace/home`, and the demo project lives in `~/.timon/workspace/timon-demo`. A mission never receives the `~/.timon/workspace` folder itself, which holds the other agents' folders, with one exception: an agent whose working folder is exactly that folder, as setup made it up to version 0.1.8, keeps it, for reading and writing. Its missions then also reach the other folders in it, and the daemon log says so once for each such agent. Give that agent a project folder, or a folder inside `~/.timon/workspace`, to fence it more tightly.

Codex and Claude Code have sandboxes of their own, which cannot run inside another one. In a fenced mission, Timon turns them off and the fence takes over: for Codex, it applies the permission level you chose, so a read-only mission cannot write its working folder either. Codex's **Auto** mode relies on a reviewer that judges what its own sandbox refuses: with that sandbox off, the reviewer is never asked, so where the fence applies Timon does not offer Auto for Codex and runs a Codex agent set to Auto in **Accept edits** (see [Codex Auto-review](agents.md#codex-auto-review)).

## Missions in full access

When a mission runs in the **Bypass** permission mode (`bypassPermissions`, or `danger-full-access` for Codex), you trust its agent with your account: the fence then only keeps **Timon's own files** from it. Such a mission:

- can write everything your account can write: your home folder, your other repositories, your tools' settings and caches;
- can open Unix sockets: Docker, `ssh-agent` (so `git push` over SSH works), the desktop session bus and, through it, the system keychain. On macOS it can also update your login keychain, so a CLI renews its own sign-in;
- can read your SSH and GPG keys, your cloud credentials and the sign-in of the other coding CLIs, which `git push`, `gh` and the cloud CLIs need;
- still cannot read or change Timon's data folder, except its own folders in it, as above: the operator token, the key of the secrets vault, the database and the configuration stay out of its reach. A folder you list in `host.isolation.deny` stays closed too.

The mode is read when the mission's CLI starts. Changing the permission mode of a running mission restarts its CLI, which gets the fence of the new mode.

On Linux, Landlock cannot keep a folder closed inside a folder it opens. A mission in full access therefore cannot create a new file or folder directly in the folders that contain Timon's data folder (usually your home folder itself, `~`): it can change the files already there, and write anywhere below them. A tool that saves a file at the top of your home folder by writing a new one and renaming it (some `git config --global` writes, a shell history) fails there.

Full access widens what an agent misled by what it reads (a web page, an issue, a file of a repository) can do: it can change your shell profile, your git settings or the programs your account starts, which run later outside any fence. Keep it for agents and tasks you trust.

When the fence refuses a path to such a mission, the chat names **the protection of Timon's files**, the path, and the one setting that lifts it: setting the **Mode** to **Off**, which removes the protection for every mission.

## Missions of other accounts

On an installation with [several accounts](multi-user.md), a mission started by an account that is not a superadmin runs **confined**. Its fence is stricter than the one above, whatever its permission mode:

- your home folder is closed, for reading too, except the mission's working folder and repository, its agent's and project's extra folders, the folders where its AI CLI and Node.js are installed (read-only), and your git settings (read-only);
- the folders of the other projects Timon knows are closed, even inside a folder the mission may read;
- Unix sockets stay closed, even with an exception that allows them: Docker, `ssh-agent` and the session bus would run what the mission asks for outside the fence;
- **Bypass** gives no full access: the mission keeps this fence;
- it never uses the sign-in of the AI CLI on this computer (`~/.claude`, `~/.codex`… or the sign-in made in Timon on the provider's **This computer** row), which belongs to you and holds your conversations: it runs on a [subscription account](subscription-accounts.md), and its working folder cannot be your whole home folder.

The confinement follows the account, not the screen it started from: a mission that account delegates to another agent, its Kanban tasks, its routines and a resumed conversation are confined too.

Timon never starts such a mission without that guarantee. It refuses it, and the chat says what is missing, when:

| System | Missions of other accounts |
| --- | --- |
| Linux 6.12 or later, with Landlock | Confined. |
| Linux 6.2 to 6.11, with Landlock | Confined, except that a mission can send signals to your other programs (stop them, for example). |
| Linux 5.19 to 6.1 | Refused: there a mission could empty a file it cannot read. |
| macOS | Confined, except that a mission can send signals to your other programs and ask your login keychain for an item it holds. |
| Linux without Landlock, Windows | Refused. |
| Any system, with the **Mode** set to **Off** | Refused. |

It is also refused when the mission would run on this computer's own sign-in of its AI CLI, or when its agent's working folder is your whole home folder: give the account a subscription account, and its agent a project folder. A refused Kanban task is blocked with the same reason.

Still open to a confined mission, as to any program on your computer: the network (the internet, your local network, and Timon's interface, where it acts with its account's permissions), the shared temporary folders (`/tmp`), and the system files every account of the computer may read. The extra folders and exceptions a person allowed to change them has given its agent or project still apply: review them before you let other accounts use that agent. **Settings › Security**, row **Other accounts' missions**, and `timon doctor`, line `other accounts`, say what this computer gives them, and list these limits.

Superadmins, and the jobs of a plugin, are not confined: their missions get the fence above. An installation with one account is unchanged, since its account is a superadmin. To trust every account like a superadmin, set `host.isolation.accounts` to `trusted` in `timon.config.json` (see the [configuration reference](../installation/config-reference.md)); there is no switch for it in the app, and a mission can neither read nor change that file. Account permissions then no longer hold against their missions.

## Missions another computer causes

A plugin that links several computers can place a Kanban task or start a mission on this one for another computer. Its brief then comes from a computer whose owner is not you: a prompt injection that reached that computer is enough to turn the mission against yours, even if the other person means no harm. So such a mission always runs [confined](#missions-of-other-accounts), with the same strict fence as a mission of another account, whoever it runs for, a superadmin included. On top of that:

- what it does inside Timon is limited to reading tasks, missions and traces and sending notifications, whatever its account may do;
- what it starts in turn (a mission it delegates, a fork, a task it creates) is marked the same way and gets the same fence.

Timon never runs it without that guarantee, and never falls back to an unfenced launch. It refuses it, and a Kanban task is blocked with the reason, when:

| Cause | What to do |
| --- | --- |
| Windows | Nothing: no mission another computer causes runs on Windows, read-only ones included. People can still take part, send messages and publish by hand. |
| The **Mode** is **Off** | Choose **Automatic** or **Required**. |
| No fence on this computer (a Linux kernel with neither Landlock nor unprivileged user namespaces, a Timon package that has been altered) | Update the kernel, or reinstall Timon. |
| Linux without Landlock | The fence Timon uses there instead is not qualified yet: use a kernel with Landlock. |
| Linux older than 6.2 | A mission could empty a file it may only read: update the kernel. |
| Its agent runs in **Bypass** | Give the agent a guarded permission mode. |
| A Unix socket exception applies to it, for every mission, its agent, its project or its AI tool | Remove the exception, or use another agent. |
| It would use this computer's own sign-in of its AI tool, or its agent works in your whole home folder | Give the agent a [subscription account](subscription-accounts.md) and a project folder. |

macOS and Linux 6.2 or later with Landlock qualify, with the limits listed for [missions of other accounts](#missions-of-other-accounts). **Settings › Security**, row **Missions from other computers**, and `timon doctor`, line `remote execution`, say whether this computer accepts them, and why not. Plugins read the same answer, so the computers that would send work can tell before they send it.

To run such missions without that guarantee anyway, set `host.isolation.remoteExecution` to `unisolated` in `timon.config.json` (see the [configuration reference](../installation/config-reference.md)). The app and `timon doctor` then show **unisolated execution**: those missions run like your own, with the fence of the **Mode** above. There is no switch for it in the app, no request can set it, and a mission can neither read nor change that file. Windows stays refused even then.

## What it does not cover

The fence protects Timon and your computer from a mission. It does not make what the mission writes safe to run:

- **Code planted in your projects.** A mission writes its working folder, and a task that works in a separate copy of the repository can also write the project's main folder, as a merge does. It can change scripts, build outputs or files you will run later, outside Timon. Read the changes before you run them.
- **The configuration folder of the backend it uses.** If missions share the backend account you use yourself in a terminal, a mission can change settings that the CLI applies the next time you start it. Give missions their own backend accounts ([Subscription accounts](subscription-accounts.md)).
- **Missions of the same agent.** They share the agent's package cache (below): a mission can leave a package there that a later mission of the same agent runs. Other agents are not affected.
- **Shared temporary folders.** `/tmp` on Linux and macOS, and the per-user temporary folder of macOS, stay readable and writable by missions, as by any program. Keep nothing secret there.
- **macOS system services.** The fence covers files and sockets, not the services macOS offers to every program of your session. In particular, a mission can still ask your login keychain for an item it holds, as any program you run can. It cannot add, change or delete an item, though: a command-line tool that saves its sign-in only there cannot renew it from a mission. For Claude subscription accounts, Timon moves the sign-in into the account's own folder before the mission starts ([Subscription accounts](subscription-accounts.md#sign-in)). A Claude sign-in made in Timon (**Sign in** on the Claude page, see [Settings](settings.md)) is moved the same way. The sign-in of Claude Code in your terminal stays in the keychain, so a mission that renews it cannot save it: without a long-lived token, it can end up revoked (*OAuth token revoked* in the terminal). Give Timon a long-lived token (**Settings › AI models › Providers › Claude**, row **Long-lived token**, **Create**), which missions use without renewing anything, or sign in from the app (**Sign in with the browser instead** in the **…** menu of the **This computer** row); see [Troubleshooting](../installation/troubleshooting.md#macos-the-claude-sign-in-of-the-terminal-is-revoked).

## Choosing the mode

**Settings › Security** (superadmin only) shows whether the protection is active, and sets the **Mode**:

- **Automatic**, the default: missions are fenced where this computer can do it. Elsewhere they start anyway, and the tab and `timon doctor` warn that they are not fenced. One exception: a Linux kernel with neither Landlock nor unprivileged user namespaces offers no fence at all, and Timon refuses missions there until the kernel allows one of them, or until you choose **Off**.
- **Required**: Timon refuses to start a mission it cannot fence. The chat says why, and a Kanban task is blocked with the same reason.
- **Off**: missions are never fenced. Timon asks you to confirm.

The same setting is `host.isolation.filesystem` in `timon.config.json` (`auto`, `enforce` or `off`, see the [configuration reference](../installation/config-reference.md)). On an installation with [several accounts](multi-user.md), the missions of accounts that are not superadmins never depend on this mode: they are [confined](#missions-of-other-accounts), or refused where they cannot be. The mode decides for the superadmins' own missions.

## Exceptions

Some work needs more than the fence allows: a mission that builds Docker images, or pushes over SSH, or a tool that writes a folder of your home. Under **Exceptions**, **Manage** lets you allow Unix sockets, or add writable folders, for one agent or one project. An agent's exception wins over its project's. In the configuration file:

```json
{
  "host": {
    "isolation": {
      "filesystem": "enforce",
      "writable": ["~/.cache/my-tool"],
      "exceptions": {
        "agents": { "deployer": { "unixSockets": "allow" } },
        "projects": { "website": { "writable": ["~/.cache/site-builder"] } }
      }
    }
  }
}
```

Every exception widens what a mission can do: allowing Unix sockets lets that mission run commands outside the fence through Docker or the session bus. `timon doctor` lists each opening in force. Prefer an exception for one agent to a setting for every mission.

Timon never runs a program from a folder missions may write, since a mission could replace it with its own: never give a writable exception to the folder an AI CLI or another program is installed in. A backend whose program sits in such a folder is not started, and the error names the folder and the exception to remove. With the **Mode** set to **Off**, no folder is kept from missions, so writable exceptions no longer stop a program from running.

Every object of the `host.isolation` block is strict: a key Timon does not know, or a misspelt one (`writeable`, `unixSocket`), makes the configuration invalid, and the daemon refuses to start rather than run missions with a fence other than the one you wrote. `timon doctor` prints the error with the key at fault, as does the daemon log ([Configuration](../installation/configuration.md)).

A write that the fence refuses shows up as an error in the mission ("permission denied"). If a tool you trust needs a folder of your home, add it as writable for its agent. An exception on a folder that does not exist yet opens nothing: create the folder first. The daemon log and `timon doctor` name such an exception.

## When the fence refuses a path

When the fence keeps a mission from a path its command-line tool needs, the chat says so in a notice that names the fence (Landlock, or the macOS sandbox), the path, and whether it was a read or a write:

- **Before the mission starts.** Timon checks every path inside its data folder that it hands the tool (its settings, its instructions, its own folders). If the fence would refuse one, the mission is not started, rather than failing the same way turn after turn. A Kanban task is blocked with the same sentence, for you to retry once it is solved.
- **When a turn fails.** If the tool's error names a path the fence refuses while your account could reach it, the notice names it too, as does the last error of a Kanban task. A backend set aside after such failures says the fence was the cause, instead of an unknown one.
- **During a turn that goes on.** A command of the agent that meets the fence in the middle of a turn gets the same notice, even when the agent carries on with something else. A mission shows at most five of them, so that a tool walking through your home does not bury the conversation.
- **When the tool names no path.** Some tools stop on "Operation not permitted" without saying which file (Codex: `os error 1`). Timon cannot check such a refusal against the fence, so the notice quotes the tool, says the fence may be the cause, and points to the agent's extra folders and to **Settings → Security**. It is shown once per mission.

What to do depends on the path:

- **A path inside Timon's data folder, before the mission starts**: Timon itself handed it to the tool, so it is a defect of Timon, not of your setup. Please report it. Until it is fixed, setting the **Mode** to **Off** lets missions run, without the protection. A path an agent only names in its denied tools (`Read(~/.timon/secrets.env)`) is not one: the tool never opens it, and the mission starts.
- **Timon's configuration, secrets, tokens or databases, during a turn**: the protection is working. The fence always keeps them from missions, for instance when an agent runs `timon doctor --report`. Nothing needs to change, and turning the fence off is not the answer.
- **Any other path inside Timon's data folder, during a turn**: it is a defect of Timon too, with the same workaround as above. Please report it.
- **A folder of your home**: the chat offers it in a card instead of a notice, described below. You can also add it to the agent's [extra folders](#an-agents-extra-folders), or as writable for the agent under **Exceptions**. Either applies from the next mission: the fence of a running mission does not change.
- **A credential folder** (`~/.ssh`, other tools' sign-ins, or a path of `host.isolation.deny`): the fence always keeps it from missions, and no exception opens it.

### Allow a folder from the chat

When the refused path is one an agent may be given, the chat shows a card instead of the notice: the path, whether it was a read or a write, and the folder Timon offers to open, with **Allow for this agent**, **Allow for the project** when the agent belongs to a project, and **Refuse**.

- **Allow for this agent** adds the folder to the agent's [extra folders](#an-agents-extra-folders), read-only or read-write as the refusal needed, then starts the mission again: since the fence of a running mission cannot change, Timon stops its process and sends it a message that resumes the same conversation with the folder open. The folder stays open for the agent's next missions; remove it from the **Workspace** tab of the agent's page.
- **Allow for the project** adds the folder to the [project's extra folders](#a-projects-extra-folders) instead, so every agent of the project gets it, then starts the mission again the same way. Remove it from the project's settings, under **Agent folders**.
- **Refuse** closes the card and changes nothing.

When the refusal stopped a Kanban task before its mission started, allowing puts the task back in the queue: it starts again with the folder open, as if you had retried it from the board.

The folder offered is the refused folder itself, or the folder of a refused file. Timon offers no card for its own data folder, a credential folder, a path of `host.isolation.deny`, a whole home folder or the root of a disk: those keep the notice above. Only a person signed in to the app can answer the card; an agent, a script or the `timon` command cannot. Allowing takes the same rights as changing the agent's extra folders on its page, or the project's in its settings.

`timon doctor` checks each active backend against this computer's fence: for each one, it prepares the command line a mission of that backend would get, without running it, and has the fence open every path of Timon's data folder that command names, the folders a mission of that backend uses, and the private files of Timon a mission must never read, under the policy such a mission gets. A line marked ✗ names the path and whether the policy or the kernel refused it. When the command line cannot be prepared (a backend you are not signed in to), the line says so and only the folders the fence grants are checked. Nothing it prepares is left in Timon's data folder.

## An agent's extra folders

An agent can be given folders outside its working folder, in its **Workspace** tab under **Extra folders** (see [Agents](./agents.md#extra-folders)). The fence opens each one at the access you chose: **Read and write**, or **Read only**, which stays read-only even when the folder sits inside a folder the mission may write, so a mission cannot change it. The AI CLI is told as well: Claude Code gets the folders with `--add-dir` and refuses edits in a read-only one, GitHub Copilot gets the read and write ones with `--add-dir` (a read-only one only in **Plan** mode, since Copilot has no rule that keeps a single folder read-only), Codex gets the writable ones in its sandbox.

These folders never open what the fence protects: Timon's own folder, a folder that contains it, a whole home folder or disk, and folders of credentials are refused when you add them, and checked again at every mission, since the agent's file can be edited by hand; a folder that no longer passes is left out, and the agent's page says so. A mission cannot give its own agent a folder. The fence is set when a mission starts: a mission already running keeps the folders it started with.

## A project's extra folders

A folder several agents of one project need, a second repository or a shared data folder, can be given to the whole project instead of to each agent: in the project's settings, **Agent folders**, **Manage**, then **Add a folder** with **Whole project** chosen. The row is there even before the project has an agent, so a folder can be prepared first. Every mission of the project's agents gets it, beside its agent's own folders; when both name the same folder, the wider access wins. The same checks apply as for an agent's folders, and only a person signed in to the app can change the list: an agent, a script or the `timon` command cannot. Changing it takes the right to manage projects and the right to change privileged agent settings.

Without a fence (Windows, or **Off**), a read-only folder is only a request to the AI CLI: Claude Code is not given it at all, so an edit there stays a question for you, and nothing stops a shell command from writing in it.

## Writing into another project

A mission works for its project. When it is about to write into the folder of **another project Timon knows**, outside its agent's and its project's read-and-write extra folders, Timon steps in:

- **In a conversation**, a card asks you first. It names the other project and the files, and offers no "allow for the session" or "always": your answer covers that one write.
- **On a mission nobody watches** (a Kanban task, a routine, a mission another agent started), the write is refused at once, with no card, and the conversation shows a line saying so. The agent is told to report it instead: an agent of that project should make the change, or you can add the folder to the agent's extra folders.
- **In the Bypass permission mode** (`bypassPermissions`), Timon lets the write through, in a conversation or on a mission nobody watches, with no card. The backends that ask Timon before a tool runs show a line in the conversation saying which project it wrote into; Claude Code runs without the check in this mode, so its writes are only recorded afterwards, as below. Pick it for a mission meant to work across folders, such as moving another tool's setup into Timon.
- **In the Auto permission mode**, the agent's own judge decides alone, and Timon does not step in either: what the judge lets through is written, with no card and no refusal from Timon. What the judge finds doubtful and asks about gets a card in a conversation, and is refused on a mission nobody watches, as any other doubtful action in this mode ([Permission modes](missions.md)). The write is still recorded against the other project, as below.

A write counts as one when a file tool names a file in that folder, or when a shell command runs there or writes there as far as its line says: `cd ../other-project && git commit`, `git -C`, a redirection, `rm`, `mv`, `cp` to it, `sed -i`. Reading another project never asks anything. A script that decides on its own where to write is not seen: this is a guard rail against an agent drifting into the wrong repository, not a sandbox. The fence above is what confines a process.

A write that went through is also recorded against the project it touched. In **Missions**, the mission carries that project's badge, and filtering on that project lists it too, so the conversation can be found from either side.

How each AI CLI is covered:

| CLI | Before the write | Recorded afterwards |
|---|---|---|
| Claude Code, and the providers that run on it (GLM, Kimi) | yes, for every file tool and shell command, in every permission mode but Auto and Bypass | yes |
| opencode, Hermes, Antigravity, Qwen Code, Pi | only for the calls the agent itself asks you about: in a mode where it asks nothing, it writes without a card | yes |
| Codex (Ollama Cloud included), GitHub Copilot, Grok | no: these CLIs ask nothing during a turn. The fence keeps them in their folders, and where there is none, their own options (Codex's sandbox, Copilot's path check and, in auto, its safety review; Grok has neither) | yes |
| LLMTR, which has no permission system | no | yes, when it reports its tool calls |

With Claude Code, the check is a hook Timon adds to each mission outside Bypass: switching a conversation out of Bypass restarts its CLI with the hook. In Auto, the hook is there but leaves every write to Claude Code's judge. Organisation settings that disable hooks (`disableAllHooks`, or `allowManagedHooksOnly`) turn it off.

## Package caches

Inside the fence your home folder is read-only, including the caches of npm and the other package managers. A fenced mission's package managers therefore use a cache that belongs to its agent, inside Timon's data folder: the first `npx -y` MCP server an agent starts downloads its package once, and later missions of that agent reuse it. Missions of other agents can neither read nor write it, and your own cache is never written. Deleting or renaming the agent removes it.

opencode keeps its own cache and state in a folder of Timon's data folder too, one per opencode profile ([opencode](opencode.md#where-missions-keep-opencodes-cache)).

Covered: `npx`, `pnpm dlx` and `uvx`. Not covered: `yarn dlx`, `bunx`, Deno's `npm:` packages, and the Python versions uv would have to download. They can fail inside the fence; adding their cache folder as writable for that agent is the way around it.

## Windows

There, missions run with your full account, as before: a mission can read Timon's private files, including the operator token and the vault key. What keeps a mission in its project in **auto** mode is then only the AI CLI's own options: Claude Code asks before it writes outside the project, Codex runs its own sandbox, GitHub Copilot refuses paths outside the project folders unless its safety review judges them safe, and Grok refuses only a short list of dangerous commands (see [Permission modes on Codex, GitHub Copilot and Grok](agents.md#permission-modes-on-codex-github-copilot-and-grok)). On a computer only you use, that matches what a CLI started in your own terminal can do. On an installation with several accounts, such a computer refuses the missions of accounts that are not superadmins ([Missions of other accounts](#missions-of-other-accounts)): only superadmins can start missions there. Letting other people run missions then takes a computer that can confine them (Linux 6.2 or later with Landlock, or macOS), or separate operating-system accounts.
