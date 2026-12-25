---
title: Official connectors — connect your services in one click
sidebar_position: 2.6
---

The **official connectors** are the MCP servers of services your agents can work with, such as GitHub, Linear, Notion, Sentry, Stripe or Supabase. Each one is hosted by the service's own publisher. Connecting it takes one click and a sign-in on the publisher's site: you never copy an address or edit a configuration file.

Open **Marketplace**, then the **MCP connectors** type at the top of the page. MCP is the standard that links these services to AI. The page opens on a few examples of what connectors are for, then **Connected**, the servers your agents can already be given, then the official connectors grouped by subject, under the same names as in the side column (**Development**, **Productivity**, **Data**, **Design**, **Payments**). Connectors also appear with plugins in the lists, in the search and under their subject in the side column, and the ones you connected are listed under **Installed**.

Click a connector to open its page. **Overview** shows examples of requests, how it connects, what it does, and links to the publisher's website, privacy policy and terms of use. **Agents** says who can use it. **Tools** lists the tool names Timon read the last time an agent started with the server, and says so when it has none yet.

The official connectors are provided by the **Official connectors** plugin, on by default (**Settings → Plugins**).

## Connect a connector

Press **Connect**. The first time, the window asks [**Who can use it?**](#who-can-use-it). Nothing is created until you confirm. While you are on the publisher's page, the window waits and offers to open the page again; once you have approved, it says the connector is ready, who can use it and which tools Timon found. Closing it does not cancel the sign-in. Each connector connects in one of three ways:

- **Sign-in with the publisher** (most connectors). Press **Continue to …**. The publisher's sign-in page opens in a new tab, or in your system browser in the desktop app. Sign in, approve access, and come back. If the page did not open, for example because the browser blocked it, open the connector's page and choose **Open the sign-in page again**.

  After you approve access, the publisher sends your browser to a short Timon page that takes you back to the connector's page, which says whether it worked. If the sign-in fails, the reason is shown with a link back to Timon. A sign-in has to be finished within 10 minutes and is lost if Timon restarts in the meantime: start it again from the connector's page. Opening the same sign-in link a second time only says whether the connector is already connected.
- **A key** (GitHub, for example). Paste the key in the masked field, then press **Connect**. The **Get a key** link opens the publisher's page that issues it. For GitHub, use a fine-grained personal access token: the token decides which repositories and actions your agents can reach. Timon keeps the key in its secrets vault, where it appears in **Settings → Secrets** as `MCP_APP_GITHUB_KEY`. No agent receives the key itself, and Timon sends it only to that connector. If the vault is switched off, a key connector cannot be connected.
- **No account** (Context7, for example). Press **Connect** and the connector is ready.

Connecting creates an MCP server named `app-<name>`, for example `app-linear`: it is an MCP server like the others, listed under **Connected**.

## Connected: what works and what needs you

**Connected** lists every declared server: the official connectors, the servers you or an agent added, those a plugin brought, and those Claude loads from its local configuration on this machine (the [connectors of your claude.ai account](#connectors-of-your-claudeai-account) have their own line, at the bottom of the page). Each line says where the server stands, and when it needs you, offers the one step that repairs it: sign in again, replace the key, check the settings, open the plugin or open the vault. A connector a plugin declared, or one attached on its request, says **Provided by** and the plugin's name, which leads to the plugin's page.

## Who can use it?

The same question is asked when you connect a connector or [add a server](#add-a-server-that-is-not-in-the-list), and answered again on the **Agents** tab of its page or in its **Edit** window:

- **All of Timon**: all your agents, and the ones you create later. It is ticked in advance. On the **Agents** tab, untick an agent to leave it out.
- **Some agents**: the agents you tick. Search by agent or project name, or take a whole project at once. From the keyboard, the arrow keys move from one agent to the next and Space ticks it.

**All of Timon** is only offered to an account that may [give a server to all of Timon](#give-a-server-to-all-of-timon); others choose agents. An account that does not manage agents is not asked. You can also use the **MCP** tab of the agent editor, or the MCP card of the chat sidebar. The agent receives the tools the next time it starts.

Agents running on a backend that only loads local MCP servers do not receive connectors, since every connector is a remote server.

If Linear showed **Connected** but your agent saw no tools and reported `-32001`, try a new conversation after updating Timon. Existing sign-ins work with the corrected authorization header. If the error persists, check its `error.data.reason`. For `oauth_refresh_failed` or `oauth_refresh_unavailable`, sign in again. For `upstream_unauthorized`, check the account or key with the publisher.

## Give a server to all of Timon

A server can be given to all of Timon instead of agent by agent. Every agent then gets it the next time it starts, agents you create later included, and a conversation already open takes it before its next message. No agent's settings are written.

- An agent that must not have it names it in `excluded_mcp_servers`, which wins.
- A mission that only reads and the conversion of a browser recording get no server, this one included.
- Giving it back to chosen agents leaves their own lists as they were.
- Connectors of a claude.ai account, the servers Timon adds itself and a Google account's server cannot be given to everyone.

From a terminal, the scope is one field of the server: `all`, or `agents` (the default). A write without it keeps the current one.

```bash
echo '{ "scope": "all", "transport": { "type": "http", "url": "https://mcp.example.com/mcp" } }' | timon mcp put acme
```

Giving a server to all of Timon, or changing one that already is, asks for what attaching it to every agent would: the permissions to manage MCP servers and agents, to set privileged agent settings, and to see every project. An agent cannot do it, unless its mission runs with no guardrails.

## Connectors of your claude.ai account

If you sign Claude in with a claude.ai account, the connectors you set up on claude.ai (Gmail, Asana, Box…) come with it. **Timon blocks them by default**: no agent loads them, in a chat, a task or a routine, whatever its own settings, and a connector you add on claude.ai later is blocked too. They are not listed among your connectors and do not count as connected.

When Timon has found some, one line at the bottom of **Marketplace → MCP connectors** says how many and where they stand. **Show the list** names them, **Allow** switches them on or off, and **Remove from Timon** takes them out. The same setting is on the page of the Claude provider, under **Settings → AI models → Providers → Anthropic**.

| State | Agents | In Timon |
|---|---|---|
| Blocked (default) | None loads them. | One line at the bottom of the connectors page. |
| Allowed | Claude agents can use them, and each agent's own choices apply again. | The same line. |
| Removed | None loads them. | They show nowhere: not on the connectors page, in search, in an agent's settings or in the lists of MCP servers (`timon mcp list`, `mcp_server_list`). |

Nothing is deleted on claude.ai, and each agent's own choices are kept: allowing the connectors again restores them. Once they are removed, bring them back from the Anthropic provider page.

Changing this takes an account allowed to manage MCP servers. An agent can read the setting (`mcp_account_connectors`) but not change it. From a terminal:

```bash
timon mcp account-connectors            # show the current state
timon mcp account-connectors allowed    # or blocked, removed
```

`TIMON_ACCOUNT_CONNECTORS`, set in the environment or the configuration file, decides instead, and the screens can no longer change it.

If Timon had already found such connectors when they became blocked, a notification says so once. It also names your notes connector if it is one of them.

## Disconnect a connector

Open the connector's page and press **Disconnect**. The confirmation names the agents that will lose its tools. Its MCP server is removed, and so is its key if it has one. Agents that used it lose its tools the next time they start. To revoke the access you granted at sign-in, also remove it from your account settings on the publisher's site.

If you added an MCP server called `app-<name>` by hand, the matching connector shows **Name taken**. Timon never changes or removes that server. Delete it from its page, or add it again under another ID, to use the connector.

## Add a server that is not in the list

**Add an MCP server**, at the top of the page and at the bottom of the side column, adds any MCP server: a remote address, or a program that runs on your machine. Paste what the service's documentation gives, in one field:

- an `https://` address;
- a command, such as `npx -y some-mcp-server` or `uvx some-mcp-server`;
- a `claude mcp add` or `codex mcp add` line, with its `-e`, `--transport` and `--header` options;
- a `curl` call to an MCP address, with its `-H` headers: Timon keeps the address and the headers, and leaves out the ones the protocol writes itself (`Content-Type`, `Accept`, `Mcp-…`);
- an install command, such as `curl -fsSL https://example.com/install.sh | sh -s -- --key YOUR_KEY`;
- a JSON block (`mcpServers`, `servers`, or a single entry). When it describes several servers, you pick one.

An install command describes no server by itself: the script it downloads does. Timon says which service the script comes from and offers **Read the script**. It then downloads the text of the script, without running it or saving it, and looks for the server it declares (`claude mcp add`, `codex mcp add`, an `mcpServers` block, or an `npx` command). The key you pasted fills the matching field; it stays in the window and is not sent when the script is downloaded. Only public `https://` addresses are read, up to 256 KB, and an address that contains a key is not downloaded. If the script declares no server Timon can read, look for the MCP address in the service's documentation. Skills or files the script would also install are not installed.

Timon reads the text on your machine, without an AI model: pasting runs nothing and sends nothing. It then shows what it understood, with a name you can change. A key left empty or written as an example (`YOUR_KEY`, `<token>`, `...`) becomes a password field; a real key in the pasted text is masked on screen. If Timon does not recognise the text, **Fill in by hand** opens the same settings, empty.

The window then has three tabs. **Essentials** holds what you pasted, the server, the keys it asks for and who can use it. **Connection** says whether it is an online service or a program on this computer, with its address or command and its headers or variables. **Details** holds the description and the identifier, which is worked out from the name and never replaces an existing server. A dot marks a tab where something is still missing.

**Check and add** tries the server before saving it: Timon connects to it, or starts the program, and lists its tools. A first run with `npx` may download the program and take up to two minutes. A server that signs in with OAuth is saved and takes you to its sign-in page. If the check fails, the window says why and lets you **Fix it** or **Add anyway**. A program is checked with tighter limits than a mission, so a check can fail for a program that works for your agents.

A server you added this way is changed or deleted from its **Edit** window, which has the same three tabs: its name and state, who can use it and the keys it holds (masked, replaced only when you type a new one), how it is reached, its details, and **Delete**, which asks first and names the agents that will lose it.

The headers of a remote server, an API key for example, are kept in the secrets vault and are not written into the agents' configuration: the agent talks to Timon, which adds the headers when it relays each call to the server. Once saved, a header value shows as `***` in the form: leave it as is to keep the value, or type a new one to replace it. This needs the secrets vault. If it is switched off, the server's line reads **Needs the vault** and agents do not get the server until you switch the vault back on; the headers you typed are kept and move into the vault as soon as you switch it back on.

A program that runs on your machine (a `stdio` server) with environment variables is handled the same way: its variables are kept in the secrets vault, show as `***` in the form, and are never written into the agent's configuration. Timon starts the program itself for each conversation that uses it, gives it its variables, and the agent reaches it through Timon. The program runs in the conversation's folder and stops when the conversation ends. Timon runs up to 8 such programs per conversation and, by default, as many as the parallel tasks need (at least 48 in all); **Settings → Missions → Bridged MCP servers** (`TIMON_MCP_BRIDGE_MAX`) sets that total yourself. Programs of conversations that already ended are stopped first when the total is reached. If it cannot start (the command is not found, or the total is reached, which the notification says), the agent runs without it and you receive a notification; its variables are never handed to the agent instead. A key passed on the command line is handled the same way when its flag or header names it, such as `--api-key xyz`, `--token=xyz` or `--header "Authorization: Bearer xyz"`: it is kept in the secrets vault and shows as `***` in the form; sending `***` back keeps it as long as the command and the other arguments are unchanged. The program still receives it on its command line, which other programs of your account can list: when a server accepts its key in an environment variable, prefer that. A program without variables or such keys is started by the agent's own tool, as before. Agents that cannot reach an MCP server through Timon yet, such as opencode and Hermes, start the program themselves and receive its variables, as in earlier versions. The **Run MCP servers with variables outside the agent** setting, under **Settings → Missions → Permissions**, turns this off: the agent's tool then starts the program and its variables are written into the agent's configuration, as in earlier versions.

A plugin can also provide an MCP server of its own: it appears in **Connected** as provided by that plugin, read-only, since the plugin declares and changes it. Attach it to an agent like any other server, or delete it. The agent reaches it through Timon, which passes each call to the plugin on this machine and tells the plugin which agent and conversation is calling; no key is written into the agent's configuration. If the plugin is disabled or removed, agents no longer receive the server.

Agents on opencode and Hermes do not receive a remote server that Timon relays, nor a plugin's own server, since they only load programs they start themselves.

When a server signs in with OAuth, the secret the publisher gives Timon at registration is kept in the secrets vault too. A sign-in you started stays open for 10 minutes, even if Timon restarts in the meantime: it is kept sealed in the secrets vault until the publisher sends you back. If the vault is switched off, a restart cancels it and you start the sign-in again.

Timon tells the publisher which server the sign-in is for, as the MCP specification asks, and keeps that audience with the sign-in when the access token is renewed. Servers that insist on it, Linear among them, now accept the sign-in. A server you signed in to before keeps working as it did until you sign in again. If you edit the server's address while a sign-in is open, the sign-in is refused and you start it again.

## When a server asks you to confirm

Some MCP servers ask you, not the agent, before they act, for example before sending a mail or trashing a file. When the agent's backend passes such a request on to Timon, a card appears in the conversation and the agent waits for your answer. The card names the server and the agent that called it, and shows the server's message.

- **A form.** The server may ask for a few fields: text, an email address, a web address, a date, a number, a yes or no, or a choice among values. Required fields are marked with `*`, and **Accept** stays unavailable until they are filled in correctly. A field the server describes in a way Timon cannot show leaves only **Decline** and **Cancel**.
- **A web page.** The server may instead ask you to finish on one of its pages: open the link, finish there, then come back and accept.

**Accept** sends your answer, with the values you entered, to the server. **Decline** tells it you refuse the action; **Cancel** that you do not answer. Only you can accept, from your own session: an agent, a plugin or an automation never accepts in your place. The card shows the time left: with no answer within 15 minutes (by default), Timon cancels the request and the agent goes on without it. **Delay before an MCP confirmation is cancelled**, under **Settings → Missions → Permissions**, changes that delay. Stopping the agent's turn cancels it too, and so does the end of the agent's process or of the mission.

When the card opens, Timon also posts a notification in the notification centre (and a push to your devices when push is set up), so you do not have to be looking at the conversation to notice it. The notification closes by itself as soon as the request is answered, cancelled or expired.

A mission nobody watches does not wait: in a Kanban task, a night series or a routine, Timon declines the request at once, without a card, and the agent reads the server's refusal. To let an agent send a mail or change a file through such a server, run it from a conversation.

Each request leaves a line in the mission's history: the server, its message, the answer (accept, decline or cancel), why it closed (your answer, the delay, a stopped turn, a mission nobody watches) and, for an accepted form, the names of the fields you filled in, never their values. The mission's trace shows the wait as its own step, named after the server.

Which agents pass these requests on to you depends on their backend: Claude Code does; Codex declines them itself; on Pi they are always declined (see [Pi](pi.md)). A backend that cannot carry your answer back gets a decline from Timon, so its tool call never hangs.

## What a connector receives

A connector receives what your agents send it: the requests they make and the data they include. The publisher processes that data under its own privacy policy and terms, linked from each connector's page. Timon only lists servers whose publisher is verified by the official MCP registry. Each one is reviewed before it ships, and its address and sign-in are checked. The publishers' logos ship with Timon, so nothing is loaded from a publisher's site to display them.

Who can connect connectors: an account that holds the `mcp:manage` permission (administrators by default). Other accounts see the connectors and their state, without the buttons that change them. Agents cannot connect or disconnect one, because a connector acts with your own account at the publisher.
