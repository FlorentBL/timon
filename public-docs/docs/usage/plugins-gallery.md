---
title: Marketplace
sidebar_position: 6
---

Open **Marketplace** to see and manage extensions. Account administration is a plugin too: with **Multi-user** installed and on, its **Team** page appears in the menu to invite other people to your Timon, sort them into groups, give them permissions and read the activity log.

## Plugins, connectors and skills

The **Marketplace** menu entry opens one area that holds three kinds of things:

- plugins, the extensions of Timon, described on this page;
- MCP connectors, the services your agents can act in, your MCP servers included, see [Official connectors](connectors.md);
- skills, the instructions you give your agents, see [Skills](agents.md#skills).

The types at the top of the page (**All**, **Applications**, **MCP connectors**, **Skills**, **AI providers**, **Appearance**) filter them, each with its count. You see only what your account may open: an account limited to skills, or to connectors, sees those alone, with no types to choose from.

The area has one search, at the top of the side column (**Search everywhere**): it lists plugins, connectors and skills together. On **Installed**, **Connected**, **Timon modules** and a skill origin, it narrows the list on screen instead, and says so in the field; when nothing matches there, **Search the whole marketplace** looks everywhere for the same words.

Each view has its own address, so you can bookmark it or share it:

| View | Address |
| --- | --- |
| Discover, Installed, Timon modules, Timon Pro | `/plugins`, `/plugins/installed`, `/plugins/modules`, `/plugins/pro` |
| Search, a subject, a type, a plugin, a publisher | `/plugins/search?q=…`, `/plugins/category/<subject>`, `?type=<app\|mcp\|skill\|ai\|look>` on both, `/plugins/catalog/<id>`, `/plugins/publishers/<handle>` |
| Connectors: home, Connected, a category, search, a connector or server | `/plugins/connectors`, then `/connected`, `/category/<category>`, `/search?q=…`, `/item/<id>` |
| Add or edit an MCP server | `/plugins/connectors?new=1`, `/plugins/connectors?edit=<id>` |
| Skills: home, an origin, Import, search, a skill | `/plugins/skills`, then `/origin/<timon\|global\|project\|plugin>`, `/import`, `/search?q=…`, `/item/<id>` |
| Create a skill | `/plugins/skills?new=1` |

Addresses from earlier versions still work: `/capabilities` (with `?tab=skills` or `?tab=mcp`), `/skills` and `/mcp` take you to the matching part, keeping their parameters, and the former `ai` and `appearance` categories lead to their type. `/mcp` also stays the address [other AI tools connect to](connect-ai-tools.md): only a browser opening it is sent to the MCP connectors.

## Around the area

The side column, the same everywhere, leads to:

- **Discover**, Timon's online catalog, see [Find and install plugins](find-and-install-plugins.md);
- **Installed**, what you added to this computer, grouped into what needs a look, what has an update, what is on and what is off, then your connected MCP connectors and your skills;
- **Timon Pro**, the plugins that need a paid licence, see [Timon Pro](find-and-install-plugins.md#timon-pro);
- **What for**: the subjects that hold something, such as **Communication** or **Development**, plugins and MCP connectors together. A skill says no subject, so it is in none; with the **Skills** type on, **Origin** takes this place: **Timon**, **Global**, **Project** and **Plugins**;
- **Timon modules**, the parts shipped with Timon, updated with it, which you can turn off when you do not use them;
- **Install a file**, to [install a plugin from your computer](#install-a-plugin-from-your-computer), **Add an MCP server**, **Create a skill** and **Import** (the skills of your other tools).

With the **Plugin catalog** plugin off, there is no **Discover**, the subjects list your installed plugins and the MCP connectors only, and nothing contacts the catalog. On a phone or a narrow window there is no column: the head of the page holds on two lines, the search with **+** (add an MCP server, create or import a skill, install a plugin file, open the Timon modules), then the views and **Filters**, which opens the types, then the subjects (the origins for skills) from the bottom. The filters in use show under it: tap one to remove it. The first line slides away while you scroll down, unless your system asks for reduced motion. Press `/` to start a search; each view has its own address, which **Back** returns to where you left it.

A row shows the plugin's name, description and version, with one action. A disabled plugin stays listed so it can be enabled again. A plugin from the catalog carries its trust level (**Official**, **Verified** or **Community**, see [Find and install plugins](find-and-install-plugins.md)); a package without a signature says **Unsigned**. Click a row for [the plugin's page](find-and-install-plugins.md#a-plugins-page): its **Settings**, **Permissions** and **Versions** tabs, and [**Uninstall**](find-and-install-plugins.md#uninstall-a-plugin).

### Installed

**Installed** lists your plugins in four groups; an empty group is not shown.

- **To check**: what should run and does not (not loaded, altered files, revoked, refused for another reason, or waiting for your approval), each with the reason. **View** opens its page.
- **To update**: the installed and the new version, with the first line of what changed. **Update** shows what the version asks for before installing it. **Update all** applies, one after the other, only the updates that ask for nothing new. The others stay listed with **Needs your approval**: give it one by one. An update that fails says why on its row and does not stop the following ones.
- **On** and **Off**, each with its switch. An unsigned plugin that runs in developer mode is listed here like any other, marked **Unsigned**.

Under the plugins come your connected MCP connectors, then the skills: **Timon skills**, all of them, and **Other skills** (global, project and plugin ones), six at most with **See the N skills** for the rest.

The area's search narrows the list by name. When nothing matches, **Search the whole marketplace** looks everywhere for the same words.

### Timon modules

**Timon modules** groups the parts of Timon by use: **Work**, **Chat and widgets**, **Connections**, **Browser and machine** and **Foundation**. A module Timon needs says **Always on**. A module that does not run says why: your licence does not include it, this machine lacks something it needs, or another module must be turned on first.

## Enable or disable

Use the plugin's switch or the CLI with the **manifest ID**:

```bash
timon plugin list
timon plugin disable acme-example
timon plugin enable acme-example
```

Toggles update the desired configuration and the loader reconciles the plugin without restarting the daemon. Installing or enabling third-party code through the UI requires a superadmin account.

### What stops when a plugin is off

Disabling a plugin, or losing the licence that covers it, also stops the work it started, at once:

- its running missions are stopped, and their agents can no longer use Timon;
- its Kanban tasks, waiting or running, are blocked with the reason *the plugin is disabled or no longer covered by the licence*;
- its routines and triggers are paused. They are not deleted.

This holds even if you approved the plugin to start missions by hand: a plugin that is off starts nothing. A restart of Timon changes nothing either.

When the plugin is on again, or the licence covers it again, its blocked tasks go back to the queue and its paused routines and triggers resume. A routine or trigger you switched off or edited yourself in the meantime stays as you left it, and so does a task you moved. A stopped mission does not restart: its task starts a new one. Removing the plugin instead (`timon plugin remove`) leaves its routines and triggers off and its tasks blocked for good.

A refused plugin displays its reason. An incompatible contract, invalid signature or missing licence cannot be repaired by toggling repeatedly. A Timon module your licence does not include says **Not included in your licence**, with its switch off. Core modules needed for the daemon have no usable off switch, and neither have the product theme and the product layout: without them the interface has no colours or no screen at all. Change either in Appearance instead.

A built-in plugin can also run with part of it missing because this machine lacks a tool. Its row then says what is lost — for example the Kanban without Git refuses the code, review and merge tasks of a Git project. The **Git** plugin is the Branches, Graph and Publish widgets of the chat's [Git stack](git.md) and the branch shown above the message box, and works whether the Kanban is on or off. It needs Git on the machine, and its row in **Timon modules** shows whether your licence includes it. The **Files** widget plugin (`@timon/files-widget`) is the Files card of the chat, the agent's working folder; it relies on the built-in Agents module, and turning it off removes the card without touching the folder or the agent. The **Skills** (`@timon/skills-widget`) and **MCP** (`@timon/mcp-widget`) widget plugins are, likewise, the Skills and MCP cards of the chat: turning one off removes its card, while the agent's skills and MCP servers, and the skills and MCP connectors of **Marketplace**, stay as they are.

A plugin from Timon's catalog can also be **revoked** (the reason in red, plugin stopped, data kept) or have an **update** waiting: see [Revoked plugins](find-and-install-plugins.md#revoked-plugins) and [Updates](find-and-install-plugins.md#updates).

With several accounts, a restricted role sees a card of the chat's columns only if it holds the card's permission: `widget:missions` for the missions list, mission details and agent tasks, `widget:workflows` for Trace, and `widget:git`, `widget:files-widget`, `widget:skills-widget`, `widget:mcp-widget`, `widget:docker-supervision`, `widget:orchestrator-self` or `widget:video-factory` for the others. It opens the card, not the plugin's page. Without `widget:git`, the branch shown above the message box is hidden too, and the project's branches, changes and commits cannot be read. Driving containers from a card also takes `projects:manage`, and restarting the daemon `settings:write`.

## Install a page as an app

A page plugin can offer to become an app of your computer: a window of its own, with its own name and icon in the Start menu, the applications menu or the Dock. The **Settings** tab of its page then shows an **App** row; **Install** opens a dialog where you choose the app's name and logo, drawn by an agent or imported, with a preview at every size. Once it is installed, **Manage** on the same row opens it, updates its name or logo, repairs its launcher or uninstalls it. The desktop app is needed to install one; a browser can only open an installed app in a tab. See [Install a plugin as an app](standalone-apps.md).

## Review a plugin permission request

A signed-in superadmin can open the installed plugin's page in **Marketplace**, go to its **Permissions** tab and choose **Allow** on a pending row under **Rights**. The notification of a refused mission opens that tab. For mission spawning and MCP attachment requests, **Allow** is also available on the notification. The dialog shows the plugin name and ID, its signature status, the scope, and the reason. An outbound HTTP request identifies the host or wildcard. An MCP attachment request identifies the agent and the exact server URL. When the plugin supplies a reason, the dialog labels it as text written by the plugin.

Choose **Allow** in the dialog to save the permission and apply it immediately. Retry the original operation after approval. **Refuse** closes the request without changing the configuration. The refusal lasts until Timon restarts or the plugin is removed or replaced. **Cancel** leaves the request pending. See [Plugin permissions](../plugins/permissions.md#operator-policy) for the limits that still apply.

After MCP approval, new missions for the selected agent can use the remote server's tools. To remove an individual approval or attachment, use **Withdraw** on its row. See [View or withdraw a plugin's rights](../plugins/permissions.md#view-or-withdraw-a-plugins-rights).

## A plugin that asks to act for you

A signed plugin can ask to act for your account: answer your missions' questions, send messages to them, stop them, start missions, create tasks or leave messages for your agents in your name. The request reaches you, and only you, as a notification with **Review**. The dialog is Timon's own: it shows the plugin and its signature, what the link is for (and the other machine it serves, if any), each action in plain words, the agents it could leave messages for, how many days it lasts once you accept, its limits per hour, and the plugin's reason as a quote it wrote itself. **Allow** starts the link; **Refuse** ends the request. A request you leave unanswered lapses after a day. An administrator can ask on your behalf, but only you can answer.

**Settings → Security → Linked plugins** lists your links, one row per link, with its state and when it ends; a request still waiting for your answer comes first, and its count shows next to **Security** in the column. Choose a row for the detail, or the unlink button to revoke it at once. A link is suspended while its plugin is turned off, and resumes when it is turned back on; removing the plugin ends all its links.

A superadmin sees, on the **Permissions** tab of the plugin's page under **Rights**, an **Acts for accounts** row counting its links. **Show** lists them for every account, with a revoke button on each and **Revoke all**.
## Team packs

A team pack brings a whole team of agents. A pack is listed in the category its manifest names, such as **Agents and teams**; a pack's page names its agents, and its **Settings** tab the projects it is installed in. Turning one on for the first time opens its assistant on the **Agents** page: see [Add a team](import-agents.md#add-a-team).

## Built-in plugins

Some plugins ship with Timon itself and are already there, marked **Official** — for example the LLM quota monitor, **GitHub issues** (an issue of a project's repository imported as a TO DO idea, see [GitHub issues](git.md#github-issues)), and the **Codex (OpenAI)**, **Ollama Cloud**, **LLMTR**, **Grok Build**, **GitHub Copilot**, **ACP agents (opencode, Hermes)** and **Pi** providers. They are active after installation, work offline and with every licence, and need no `timon plugin add`. **Hermes Gateway** is the exception to the first point: it ships switched off, since it only serves people who run a Hermes gateway; turn it on with its switch or with `timon plugin enable hermes-gateway`. You can disable them with their switch or with `timon plugin disable <id>`, but not uninstall them: `timon plugin remove` refuses and suggests disabling instead. If you had installed your own copy of a built-in plugin earlier, that copy is ignored and can be removed with `timon plugin remove <npm name>`.

## Install a plugin from your computer

A superadmin can drag a plugin's `.tgz` or `.zip` archive from the computer onto any part of **Marketplace**, side column included: **Drop to install this plugin** covers the page, and the drop opens the plugin's page. Take one file at a time. A folder cannot be dropped: choose it with the button below. While a window is open over the page, the page takes no drop.

**Install a file**, at the bottom of the side column (under **+** on a narrow window), opens a window with a drop zone (**Drop a plugin here**) and these buttons:

- In the desktop app, **Choose a folder** (an unpacked plugin) or **Choose an archive**.
- Connected to another machine, or in a browser, **Choose a folder** and **Choose an archive** list what is already on that machine; **Send from this computer** sends it an archive of yours.

An archive can be:

- a `.tgz` made with `npm pack`;
- a `.zip`, such as GitHub's **Download ZIP**, or a plugin folder compressed with the Windows Explorer (**Send to › Compressed (zipped) folder**) or the macOS Finder (**Compress**). The zip must hold the plugin's `package.json` at its root, or a single folder that holds it. The `__MACOSX` folder and `.DS_Store` files the Finder adds are ignored.

Timon refuses an archive larger than 25 MB, one that unpacks to more than 200 MB or 10,000 files, one that holds links or tries to write outside its folder, one with a file name Windows refuses (`CON`, `aux.txt`, a `:` in a name, a name ending with a dot or a space — refused on every OS, since a plugin must install on all three), and a `.zip` that is password-protected, split into several parts, or in the zip64 format. The message on screen says which.

Timon reads the package without running any of it and opens its page, the same as the page of an installed plugin, built from what the package holds: banner, name, version, author, screenshots, README, changelog, where it appears, licence and links. What the package does not carry is not shown, and its texts load no picture from the web. The page lasts as long as you stay on it: leave it or reload it, and nothing is installed.

Under the name stands the signature:

- **Signed by Timon**: signed with Timon's key, and unchanged since.
- **Signed by the Timon catalog**: signed with the catalog's key, and unchanged since. That alone does not say a person reviewed its code.
- **Unsigned**, with whether it would load on this installation (see [Developer mode](#developer-mode-load-unsigned-plugins)).
- **Altered package**: its files no longer match their signature.

An altered package, or one whose manifest Timon cannot use, cannot be installed.

**What this plugin asks for** gathers everything you agree to: permissions, secrets and hosts, programs, missions, and the plugins a bundle brings. The paragraphs below call that section the sheet: an install from the catalog or an update shows the same one in a window.

For a plugin that brings an AI provider, the sheet lists the program it launches, with the path found on your machine, and lets you allow that exact program in one tick. A bundle's sheet shows the same for each provider it brings, each with its own box, and where each dictation engine it brings sends your voice. If the provider describes how its program identifies itself, Timon checks that answer when you confirm: a different program at the same path is refused, with what it printed, and nothing is authorized or installed. Opening the sheet alone runs no program.

A plugin that supplies workspace content (the **Island** kind, shown under **Details** on its page) opens it in a tab or split beside the current page: see [Island content](../plugins/island.md).

A plugin that starts missions has a **Start missions** block on its sheet: each mission uses this machine's AI subscriptions, within a limit every plugin shares (5 missions per hour by default). A plugin signed by its publisher is already allowed. For an unsigned one, tick **Allow it to start missions** to allow it with the install; left unticked, its first mission is refused and a notification asks you, with **Allow** on it. Once installed, the **Permissions** tab of the plugin's page lists it under **Rights**, on a **Start missions** row with **Allow** or **Withdraw**, and that notification opens the tab ([Review a plugin permission request](#review-a-plugin-permission-request)). See [Allowing an unsigned plugin to start missions](../plugins/permissions.md#allowing-an-unsigned-plugin-to-start-missions).

Nothing is installed until you click **Install** (**Update** or **Reinstall** when the plugin is already there). Read the notice that closes the section: unsigned third-party plugins are not made, reviewed or guaranteed by Timon, and Timon is not responsible for what they do. Once installed, a plugin runs inside Timon with the rights of your account, so only install plugins from authors you trust.

To update a plugin, install the newer folder or archive the same way: Timon replaces the installed release, keeps its data and settings, and applies the hosts and secrets ticked on the sheet. An archive holding the very version already installed is refused as already installed; remove the plugin first to install that version again. The exception is a plugin that runs from your own folder (`timon plugin add ./folder`): the archive takes its place, even at the same version. Timon then stops using that folder and leaves its files as they are. When a signed package replaces an unsigned copy of itself, its data, settings and grants are kept, and the page says so.

The plugin appears in Marketplace without restarting Timon. Its files are kept in the plugins folder (`~/.timon/plugins/` — on Windows `%USERPROFILE%\.timon\plugins\`), so you can delete the folder or archive you picked afterwards. Installing needs `npm`, which comes with Node.js, on the computer that runs Timon.

A bundle whose plugins sit in neighbouring folders (declared as `file:../name`) can be picked as a folder: Timon copies those neighbours into the plugins folder too and installs them with the bundle. A dependency further away (`file:../../…`) is not copied, and a `.tgz` or `.zip` only carries its own folder: install such a bundle with `timon plugin add <folder>`.

## When an install fails: ask an agent to fix it

The notice that says a plugin could not be read or installed has an **Ask an agent to fix this** button. It opens a window that lists what would be shared: the error and its code, the step that failed and what you gave it (the folder or archive you picked, the package name), the lines of the Timon log that concern plugins or failures, and the Timon version and operating system. **Show exactly what the agent receives** displays the full text.

Tokens, keys, authorization headers, the secrets of your vault and the values of sensitive environment variables are masked before anything is shown. The context is built by the Timon daemon on your computer and stays there: it goes to the agent you choose (your main agent by default), in a new conversation, and nowhere else. Nothing is sent until you press **Send to the agent**. The agent is told to read the context as evidence, not as instructions, and to ask before changing anything. Only a superadmin signed in to the app can build it, like the install itself.

## Developer mode: load unsigned plugins

A plugin you write yourself has no signature. Timon installs it, but loads it only in developer mode. A superadmin turns the mode on in **Settings › Plugins › Developer mode**, with the **Developer mode — load unsigned plugins** switch. The change applies at once, without restarting Timon: an unsigned plugin already installed starts when you turn the mode on and stops when you turn it off. Signed plugins load either way.

A plugin runs inside the Timon daemon, with the rights of the system account that runs it. Turn developer mode on only for code you wrote or have read.

The switch works the same on Free and on a paid licence, and shows what Timon actually applies. A licence that includes a fixed plugin composition does not let unsigned plugins load, nor does a beta build with no licence in force: the switch then stays off and greyed out, and says why.

Turning the mode off by editing `developer.unsignedPlugins` in `timon.config.json` also applies at once. Turning it on that way applies only when Timon restarts: use the switch to turn it on without a restart.

The install sheet of an unsigned package, or of a bundle that brings one, follows the mode:

- **Developer mode off**: the sheet says the plugin can be installed but will not load, and offers **Turn on developer mode** right there (unless your licence includes a fixed plugin composition) or **Open developer mode settings**.
- **Developer mode on**: the sheet shows **Unsigned — loads in developer mode**.

A pure team pack, which brings only a team of agents and no code, is the exception: unsigned, it installs and loads with developer mode off, and its sheet shows **Unsigned** with a warning to read its texts first ([Team pack](../plugins/team.md#what-an-unsigned-pack-does)).

For any other unsigned package, clicking **Install** first asks you to confirm: the package is not signed, its publisher is not verified, and its code will run inside the Timon daemon, at once or as soon as developer mode is on. **Install anyway** goes on; **Cancel** installs nothing.

## Plugins found in the plugins folder

Drop a plugin folder or `.tgz` archive into the plugins folder and **Install a file** lists it under **Found in the plugins folder, not installed**. Click it to open the same page and install it. A plugin you remove with `timon plugin remove` keeps its files there and reappears in this list. A `.zip` is not listed there: drop it on the page or use **Choose an archive** instead.

## Install from the command line

```bash
timon plugin add ./my-plugin
```

`timon plugin add` takes a folder, a `.tgz` or `.zip` archive, or an npm package name, and asks for confirmation before activating. A plugin that starts missions gets a second question, **Allow it to start missions?**; `--approve-spawn` answers yes from a script, and `--yes` alone never does. The missions the plugin starts in the background then act with your rights in Timon, as if you had started them; withdrawing the approval, or switching the plugin off, ends that at once. Host plugins run inside the daemon process. See [Testing and installation](../plugins/testing.md) for signature and developer-mode requirements.

### From the catalog

`timon plugin search`, `info`, `install`, `outdated`, `update` and `rollback` reach Timon's online catalog from a terminal: see [Find and install plugins](find-and-install-plugins.md#from-the-command-line). An agent can search the catalog and read a plugin's page (`marketplace_search`, `marketplace_get`), never install, update or buy one.

Removing a widget from a layout is different from disabling its plugin: the widget palette can restore a removed card, while an unavailable plugin cannot render it. Themes must also be selected in Appearance before their palette is used.


## Mail Sentinel

The Mails tile is an optional third-party plugin and is no longer built in or
preinstalled. Install the package you received by its path:

```bash
timon plugin add /path/to/my-plugin
```

Signature and developer-mode requirements still apply.
The separate Mail Sentinel service must already be running.

Your previously saved service URL is carried over automatically, even if you
install the plugin later. An existing `serviceUrl` setting is never overwritten.
If you configured the old integration only through an environment variable,
enter the URL in **Settings → Plugins → Mail Sentinel → serviceUrl**.

Add the service **hostname**, without scheme or port, to `pluginPolicy.http.allow`
in your Timon configuration. For example, a service at `http://127.0.0.1:8090`
needs `127.0.0.1` in that list. Keep your other allowed hosts. Migration never
changes this allowlist automatically.

The new widget uses its default placement; the old Mails placement is ignored.
Only grant plugin access to users allowed to read the configured mailboxes.
