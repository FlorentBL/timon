---
title: Secrets
sidebar_position: 2.7
---

The **Secrets** page is where you keep the values your agents and plugins need but must not leave lying around: API keys, tokens, passwords. Timon stores each value encrypted, hands it only to the ones you choose, and writes down every use. No page, command or tool shows a value again unless an administrator asks to reveal it.

Open **Secrets** in the menu. The page is provided by the **Secrets** plugin, on by default (**Settings → Plugins**). With the plugin off, no secret reaches an agent: missions start with a short, fixed set of system variables and nothing else.

## What the vault does

- **Keeps values encrypted.** The key lives in your system keychain, or in a file in your Timon folder when there is no keychain. Timon never creates a new key when it cannot read the old one: it stops instead, so nothing is lost by accident. See [Rotate the key](#rotate-the-key).
- **Starts missions with a short environment.** A mission receives a small set of system variables (`PATH`, `HOME`, the language, proxies…) and the secrets opened to it. It no longer inherits everything the daemon knows.
- **Decides who receives what.** Each secret has recipients and, if you want, conditions. The same rule serves every use: the environment of a mission, a call made by Timon, a plugin.
- **Keeps a journal.** Every delivery, use, refusal, reveal and change is recorded, without the value.

A new secret starts with **no recipient**: only Timon holds it. Nobody receives it until you open it.

## Who receives a secret

A secret is open to one or more **recipients**:

| Recipient | Who receives it |
| --- | --- |
| **All agents** (`everyone`) | Every agent, in every project. Plugins are not included. |
| **Project** (`project:<slug>`) | Every agent working in that project. |
| **Agent** (`agent:<name>`) | That agent only. |
| **Plugin** (`plugin:<id>`) | That plugin only. |

Recipients add up: a secret open to a project and to one agent goes to both.

Opening a secret to **All agents** never reaches a plugin. A plugin receives a secret only when it is named, so that installing a plugin never hands it every key your agents share. See [Secrets for plugin authors](../plugins/secrets.md).

The older names still work in commands and in plugin documentation: `global` means `everyone`, and `agent:plugin:<id>` means `plugin:<id>`.

### Conditions

A **condition** narrows a secret. It is not a recipient: removing a recipient never widens a secret, and a condition is removed on its own.

- **Reserved for a backend's credentials** (`--only-backend`). The secret is kept for the process of that backend itself, such as the sign-in key of a backend profile. It is not put in the environment of missions, and it does not reach plugins or calls made by Timon. Several backends mean any of them. A secret with this condition and no recipient is for that backend's process, whichever mission it runs. The page says it this way: "Reserved for the Codex backend's credentials (not in the agents' environment)". Adding the condition shows the same explanation.
- **Until a date** (`--expires`). After the end date, nobody receives the secret: no mission, no call made by Timon, no plugin. The attempt is written in its journal as refused, and the page shows the date. A date alone means **the end of that day, in the local time of the machine where the browser or the command runs**: `--expires 2026-12-31` is valid through the whole of December 31. A date with a time (`2026-12-31T12:00:00Z`) keeps its exact instant. Timon stores one instant, so the page and the command line choose the same one.

Setting or lifting a condition is for a superadmin.

### A condition and "used by Timon" do not go together

A secret reserved to a backend is only handed to that backend's own process. A secret [used by Timon](#variable-or-used-by-timon) is only served by the broker, which never serves a reserved secret. Together, nothing could ever use the secret, so Timon refuses to save the pair: creating a secret like that, adding a backend condition to it, or switching a reserved secret to "used by Timon" answers `secret_broker_backend_condition`, and says what to remove. A reserved secret that is an environment variable stays allowed.

A secret that was saved this way before the refusal existed is not changed. The page files it under **To check**, marked `unusable`, and its sheet offers **Remove the reservation**; the lists carry `unusable` with the reason `broker_with_backend_condition`.

## Separate values

A name can hold more than one value. `GITHUB_TOKEN` can have a general value for all agents and a **separate value** for one project, one agent or one plugin.

Add one from the secret's sheet: open **Advanced**, then **+ Another value for a project, an agent or a plugin**. On the page, each value is its own item: `GITHUB_TOKEN · Project acme` and `GITHUB_TOKEN · All agents · except acme`.

When several values of the same name reach the same agent, **the most precise one wins**:

1. a value of the agent's own (or of the plugin);
2. a value of its project;
3. the general value for all agents.

Between two values at the same level, the one reserved to the backend wins, then the most recently written one. An agent only ever sees one variable per name.

The sheet of the separate value says it under **Who can use it**: "Its own value, instead of the one all agents receive."

## Variable or used by Timon

Each secret is used in one of two ways, chosen under **Advanced** in its sheet, at **How agents use it**.

- **Environment variable.** The agent receives the value in its environment, under the name of the secret. Anything the agent runs can read it.
- **Used by Timon, never shown.** Timon makes the call in the agent's place, so the agent never holds the value. An agent calls a service with the tool `timon_http_call`, naming the secret, and Timon adds the credential itself. Git can use the same secret through `git config credential.helper "timon git-credential"`.

A secret used by Timon is never put in an environment, even when it is open to the agent. It lists the **hosts** it may be sent to. The list is required, so that an agent cannot have Timon send a key to a site you never chose. A host is a plain name, without a scheme, a port or a path, and it also covers its subdomains. Timon does not follow redirects, and the agent cannot replace the credential header.

The sheet offers templates, so you never write the injection by hand:

- **Bearer token**: sent as `Authorization: Bearer <value>`;
- **Custom header**: sent in a header you name, with the value as its only content;
- **GitHub (git)**: Timon answers git's credential requests inside mission worktrees;
- **Advanced mode (JSON)**: edit the specification directly.

## The page

The page is laid out like a password manager, in three columns.

**Folders**, on the left:

- **All secrets**;
- **To check**: what needs you. A secret an agent created and nobody can use yet, a secret whose access ends within a week or has ended, a secret used by Timon that is also reserved to a backend, which nothing can use. Then two pieces of advice: a secret given to agents that none of them has used for 30 days (or never used, 30 days after it was added), and a value that has not changed for six months;
- under **Who can use it**: **All agents**, one folder per project, **Plugins** when a plugin has one, and **No agent**. A secret given to an agent is filed under that agent's project; a secret an agent created and nobody can use yet, under the project of that agent; a secret reserved to a backend, under **No agent**.

The project folders are grouped by workspace, in its colour, with the number of secrets of its projects; the projects without a workspace come under **To sort**. Select a workspace to fold or unfold it: Timon remembers it in this browser. Past eight project folders, the workspaces start folded, except the one of the folder you have open. On a phone, and in **Settings → Secrets**, the folders are a list at the top of the secrets instead of a column.

**The list**, in the middle: one item per value, with its name and one line saying who can use it ("All agents", "Project acme", "Agent acme.coder", "Codex only", "No agent"). A word on the right says what needs you: `to open`, `ends in 3 days`, `ended`, `unusable`, and, more quietly, `unused · 45 d`, `never used` or `to renew`. Type in the search box (or press **/**) to filter by name, note or that line, for example `project acme`. **New** creates a secret: give it a name (capital letters, digits and underscores, starting with a letter, as for an environment variable) and a value, then open it. The button beside it imports a `.env` file (see [Import a .env file](#import-a-env-file)).

**The sheet** of the selected value, on the right:

- first, what needs you, with one button: **Give access to** the agent that created it, **Extend** an end date, **Remove the reservation** of a secret nothing can use, **Delete this secret** when no agent uses it any more, or **Replace the value** when it has not changed for six months (renewing a key now and then limits the harm if it ever leaked: make a new one where it comes from, then paste it here);
- **Value**: hidden. The eye shows it, the pencil replaces it. **Changed** gives the date the value itself last changed; changing who can use it does not move that date;
- **Who can use it**, in words, with **Change access** to add or remove a recipient;
- **Last use** (the arrow opens the journal, see [What is recorded](#what-is-recorded)) and the creation date;
- **Advanced**, folded: the end of access, the backend it is reserved to, how agents use it (variable or used by Timon, with the hosts and the template), and another value of the same name for a project, an agent or a plugin;
- **Delete this secret**, which deletes this value only.

**Show** reveals the value: only a superadmin signed in from a browser, who confirms their password. The value hides again after a few seconds and every reveal is logged.

In **Settings → Secrets**, the page shows one column at a time; opening a secret there goes to the full page.

### Import a .env file

The button beside **New** opens **Import a .env file**. Choose the file, or paste its content. Timon reads it in your browser, with the same rules as `secrets.env`: empty lines and `#` comments are skipped, an `export ` prefix is dropped, one pair of quotes around a value is taken off, and a `#` inside a value is kept. Each variable is listed by name, never by value, with a box to untick the ones to leave out. A variable that cannot come in says why, and stays unticked:

- **name not accepted**: the name is not capital letters, digits and underscores starting with a letter;
- **empty value**;
- **already in the vault**: an import never replaces a value; open that secret and replace it there;
- **repeated further down**: the last line of the file wins.

Then choose who can use them: **Nobody for now** (you open them one by one later), or all agents, a project or an agent. **Import** creates one secret per ticked variable.

### Told before a secret ends

When a secret has an end of access, Timon tells you in the notifications a week before, then the day before, then once it has ended; the secret is also listed under **To check** on the page. Each step is said once, and the card of a later step replaces the earlier one. Moving the date further away, or deleting the secret, closes the card.

## In the agent, project and mission sheets

You do not have to go through the Secrets page to see who receives what. The same answer, computed by the rule that does the delivery, appears in three places:

- **Agent sheet, Secrets tab**: the secrets the agent receives in its project, each with its reason ("opened to this agent", "the project's value", "all agents"). Folded below, the project's secrets that do not reach the agent, with the reason: reserved to a backend, ended, or replaced by a value of its own elsewhere. **Open a secret to this agent** is a shortcut.
- **Project sheet, Secrets section**: one line per secret that concerns the project. A secret an agent of the project created and nobody receives is first, with a button that opens it to the project.
- **Mission, the Secrets card of the conversation**: what the mission received when it started, and what it did with secrets since (calls made by Timon, refusals, requests). A secret opened after the launch has its own line: "API_KEY: opened at 14:02, after the launch", and says if `timon secret exec` was used on it since.

## What an agent sees

An agent works with secrets through a few tools. The [agent tools](agent-tools.md#what-an-agent-sees-of-its-secrets) page has the details; in short:

- **`secret_list`** shows the names the mission receives, how each is used, where it comes from and when it ends, and, for its own project only, the names that exist but are not open to it, with the reason. Never a value, never another project. An agent uses it instead of printing its environment.
- **`secret_request`** asks you for a value, with a card in the conversation. The value goes from your browser to the vault and never into the conversation.
- **`secret_create`** stores a new secret. It is created for Timon only. A card says "ACME_TOKEN was created by the agent. Nobody receives it for now" with **Open to this agent**, **To the project** and **Later**. It closes as soon as the secret has a recipient.
- **A message when a secret is opened.** A mission's environment is fixed when it starts. When you open a secret to a mission that is already running, the mission is told once, with the way to use it now.
- **`timon secret exec NAME -- command`** runs a command with the secrets in its environment, with the rights checked at that moment. A secret opened after the launch works, and an expired one is refused. Every use is in the journal as `exec`.
- **Clear refusals.** An agent that tries to manage the vault is told to use `secret_request` or `secret_create`. A secret it was not given is refused with a sentence that says to ask you to open it. A secret used by Timon is refused by `exec` and sent to `timon_http_call`.

## What is recorded

The journal of a secret (the arrow beside **Last use** in its sheet) lists, with the date and the mission:

- received in an environment, or used in a call made by Timon;
- value shown, created, requested, erased, typed into a page of the built-in browser, used with `exec`;
- every refusal, including a secret that had ended.

It never holds a value. The page's "last used" date is the last delivery or call that succeeded.

## Elsewhere in Timon

The Secrets list is not the only place where Timon keeps encrypted values. At the bottom of the page, a link lists them: **Elsewhere in Timon**. It shows how many values each one holds and where to manage them:

- **MCP servers**: variables, headers and arguments, and the sign-ins in progress;
- **Plugins**: plugin settings, connections and a plugin's own secrets;
- **Triggers**: webhook and signing secrets;
- **Machines**: device tokens;
- **Browser passwords**: the ones the built-in browser keeps. Those kept by the desktop app in the system keychain are not counted and the key rotation does not cover them.

**Manage** takes you to the page that owns the values. Nothing is moved: each one stays where it belongs.

### Retire `secrets.env`

Older installs keep some credentials of Timon itself (Telegram, push notifications, the remote-access key) in the file `~/.timon/secrets.env`. Timon imports it into the vault, with no recipient, so no agent receives it, and it keeps reading the file at startup until you remove it.

The daemon reads its own credentials in this order: the process environment (a service manager or a container keeps priority), then the vault, then the file, with a warning in the log that names the credential and never its value.

A channel file (`~/.timon/channels/<name>.json`) names the secret of its bot or webhook in `bot_token_env` or `hmac_secret_env`. To keep that secret in the vault, add it with no recipient under a name that contains `BOT_TOKEN`, `HMAC_SECRET` or `WEBHOOK_SECRET` and does not start with `TIMON_`, such as `TELEGRAM_BOT_TOKEN_WORK` or `GITHUB_WEBHOOK_SECRET`. Any other name is only read from the environment, so that a channel file cannot reach an unrelated secret. The secrets named by `api_token_env` and `reply_token_env` are only read from the environment.

Timon hands these values to the web app and the Telegram workers when it starts. After you add or change one, restart Timon; `timon app restart` alone keeps the old value. Containers started with Docker read `.env`, not the vault.

When the vault holds every key of the file, **Delete the file, the vault has everything** appears under **Elsewhere in Timon**. Only a superadmin signed in from a browser can use it, and Timon refuses while a key is still missing from the vault. The command line does the import: `timon secret import-env`, and `--delete-source` to remove the file once it is in.

## Rotate the key

**Rotate the key** under **Elsewhere in Timon**, or `timon secret rekey`, makes a new key and encrypts every value again with it: the secrets, and every other value listed under **Elsewhere in Timon**, except the browser passwords kept by the system keychain. Only a superadmin can do it.

It is safe to stop in the middle. Timon first stores the new key beside the old one, re-encrypts everything in a single step, then puts the new key in place. If the computer stops between the last two, the next start finishes the job. Keep a backup of the key: with no key, the values cannot be read again.

## From the command line

`timon secret` does everything above, and never prints a value: the value is always piped on stdin.

```bash
printf %s "$TOKEN" | timon secret set GITHUB_TOKEN --scope everyone --stdin
timon secret grant GITHUB_TOKEN --scope project:acme
timon secret grant GITHUB_TOKEN --expires 2027-01-31
timon secret effective --agent acme.coder --project acme
```

The full list of options is in the [CLI reference](cli-reference.md).
