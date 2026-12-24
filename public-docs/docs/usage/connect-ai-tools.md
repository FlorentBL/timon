---
title: Connect Timon to other AI tools
sidebar_position: 2.65
draft: true
---

Claude, ChatGPT, Cursor and other AI apps can use Timon's tools: start a mission, read and update the Kanban, message your agents, search their memory. You give the app **one address**, sign in to Timon once and allow it. There is no token to copy and no configuration file to edit.

## Find the address

Open **Marketplace**, then the **MCP connectors** type under the tabs. The **Timon in your other tools** section, at the top, shows the address to paste, with a **Copy** button. It ends in `/mcp`.

Which address it shows depends on how this Timon can be reached:

- **Your Tailscale address** (`https://<machine>.<tailnet>.ts.net/mcp`) once the web interface is published on your tailnet. Only devices on your tailnet can open it.
- **Your public address**, if you configured one behind your own HTTPS reverse proxy or tunnel (see [Remote access](../installation/remote-access.md)).
- **Not reachable from outside yet** otherwise. An administrator can press **Make reachable** to publish the web interface on the tailnet, with the same steps as in **Settings → Access & network**.

**Copy the address for an app on this computer**, under the address, copies `http://127.0.0.1:<port>/mcp`, for an app that runs on the same computer as Timon.

:::note Apps that run on their vendor's servers
Claude and ChatGPT **on the web** connect from their vendor's servers, which cannot reach a tailnet address. Use their desktop app on a device of your tailnet, or give Timon a public HTTPS address. Timon never publishes itself on the internet for you.
:::

## Add it to your app

Open **How to add it** under the address for a reminder:

- **Claude**: Settings → Connectors → **Add custom connector**. Paste the address.
- **ChatGPT**: Settings → Apps & Connectors → **Create** (developer mode). Paste the address and choose OAuth.
- **Other apps** (Cursor, Hermes…): add a remote MCP server, Streamable HTTP transport, with this address.

The app then opens a Timon page in your browser. Sign in if you are not signed in yet: the page names the app, the account it will act as and the site it returns to. Press **Allow**, and you are back in the app, connected.

## What the app can do

The app acts **as your account**, with your permissions and nothing more. Even an administrator's account does not give an app administrator rights. It gets the tools a person can use from outside: missions, Kanban, agents, projects, memory, skills. The tools that only make sense inside a running mission (posting cards in a chat, proposing a layout, asking for a secret) are not offered.

An app keeps its access for up to 30 days without use. Every hour it renews its access in the background; if you suspend the account, the next call is refused.

## See and revoke the apps you allowed

The **Connected apps** list, under the address, shows each app you allowed, when you approved it and when it was last used. Press the trash button of its line to revoke its access: after you confirm, the app loses access at once. To use it again, add Timon to the app again.

Each person sees and revokes only their own apps.

## Troubleshooting

- **The app says it cannot connect.** Check that the device running the app can open the address in a browser: you should reach Timon's interface.
- **"This app is not registered with this Timon".** The app's registration was cleared (an app nobody allowed is forgotten after a day). Remove Timon from the app and add it again.
- **"This app asked to come back to an address it did not register".** The request did not come from the app you added. Close the page.
