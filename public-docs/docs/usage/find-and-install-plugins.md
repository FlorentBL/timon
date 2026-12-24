---
title: Find and install plugins
sidebar_position: 7
---

Timon has an online catalog of plugins, published on timon-ai.com and signed by Timon. You browse it from **Marketplace → Discover**, install a plugin after reading what it asks for, update it when a new version is out, and put the previous version back if the update does not suit you. Plugins of the catalog are free, except those of [Timon Pro](#timon-pro), marked **Pro**.

The catalog is the **Plugin catalog** plugin (`@timon/marketplace`), on by default. Turn it off in **Settings → Plugins** and the **Marketplace** page lists your installed plugins only; Timon then no longer contacts the catalog, except to keep [revocations](#revoked-plugins) applied to plugins you already installed from it.

## Discover plugins

Open **Marketplace**: it starts on **Discover**. The area holds plugins, MCP connectors (see [Official connectors](connectors.md)) and skills, what your agents know how to do (see [Agents](agents.md)). The **types** at the top filter what you see: **All**, **Applications**, **MCP connectors**, **Skills**, **AI providers** and **Appearance**, each with its count. The side column has one search, then **Discover**, **Installed**, and **What for**: the subjects that hold something, such as **Communication**, **Development** or **Payments**, plugins and MCP connectors together. A type and a subject combine, except **Skills**, which says no subject. You see only what your account may open. On a narrow window the column becomes a band at the top. Press `/` to start a search.

**Discover** opens on a mosaic of large cards:

- two plugins put forward, the ones the catalog designates, else **Timon Mail** and **Growth Studio**. **View plugin** opens its page, where you install it or open it; a plugin that is neither installed nor listed says **Coming soon**. While the catalog cannot be read, a plugin you do not have says instead that the catalog is not available for now;
- **Connect your tools**, **Your AI subscriptions**, **Teach them your trade** and **Talk instead of typing**, which lead to the connectors, the AI providers, the skills and the voice plugins. A card shows only when your account may open where it leads and there is something there;
- up to four categories of plugins, with how many each holds.

The cards are there even when the catalog is empty or cannot be read, and so is the band that leads to [Timon Pro](#timon-pro). Under it, two lists show only when the catalog has something to fill them:

- **Most installed**: the plugins you do not have yet, ranked by installs;
- **From the community**: Community plugins.

Then **Skills** shows the last ones written, with **See all**.

A subject, a type or a search shows plugins, MCP connectors and skills as one grid of cards, each with its type written on it and one action: **Install**, **Update** or where it stands (**Installed**, **Turned off**, **Not loaded**, **Revoked**, **Withdrawn** or **Incompatible**) for a plugin, **Connect**, **Connected** or the repair it needs for a connector, **Give to an agent**, **Agents** or **Import** for a skill. A publisher's page lists one row per plugin. A search covers the catalog, your installed plugins, the MCP connectors and the skills; the modules of Timon are not part of it. The words you typed are marked, and a card says what matched when it does not show the word. Filter plugins by trust level or keep only what is **Not installed**, and sort by relevance, installs or name. If one of the sources cannot be read, it says so and the others still answer. Each view has its own address, so you can share it or go back to it. The search runs on your computer: nothing you type is sent to the catalog.

When nothing matches, **Ask an agent for it** opens a new conversation with your main agent, with a message already written in the box. Nothing is sent until you send it.

Timon reads the catalog's pages in the background after each refresh, so rows have their names and descriptions when you open the page.

Every plugin of the catalog carries a trust badge:

- **Official**: made by the Timon team;
- **Verified**: a person read its code, and the publisher's identity was checked;
- **Community**: automated checks only, no person has read its code yet.

Every plugin of the catalog is signed by Timon, whatever its trust level: a Community plugin is signed once it passes the automated checks, without anyone reading its code.

A plugin Timon revoked shows the reason in red. A version its publisher withdrew, or one that needs a newer Timon, has an amber line. None of them can be installed.

Timon keeps a copy of the catalog on this computer. Offline, or when the catalog cannot be refreshed, **Discover** shows that copy and says so.

## A plugin's page

Click a card or a row to open the plugin's page. Every plugin has one, whether it comes from the catalog, is installed, or both.

At the top: its name, its publisher, its trust level, how many times it was installed when the catalog says it, one main action (**Install**, **Update to** a newer version, or **Open** for a plugin with a page of its own) and, once installed, its switch. A warning says when nobody at Timon reviewed the code, when a signature is missing, when the plugin was revoked or needs a newer Timon, and when the page is a copy kept from before the catalog became unreachable.

Below, up to four tabs, each with its own address:

- **Overview**: screenshots, the README shown on your computer (Timon removes scripts, styles and images from it, loads nothing from elsewhere, and opens its links in your browser), and **Where it appears**, a small drawing of Timon with the places the plugin shows in. That part is drawn from what the installed package declares, so it shows once the plugin is installed. For an installed plugin, **What it brings to your agents** lists the skills it created and the connectors it declared, each leading to its page; a catalog page of a plugin you have not installed lists none, since the catalog does not announce them. Then what a bundle brings, the agents of a team pack and other plugins of the same category;
- **Settings**, for an installed plugin: one line per setting with its value and **Change**, its webhooks, where a team pack is set up, **Install as an app**, and **Uninstall** at the bottom;
- **Permissions**: what it asks for in plain words, the sensitive permissions first and the hosts it contacts named. A superadmin also allows or withdraws its rights there;
- **Versions**: the release notes, the installed version marked, and **Revert to** the version an update replaced.

The publisher's name leads to their page: the plugins they publish in the catalog, their website, and a link to their page on timon-ai.com.

## Timon Pro

**Timon Pro**, in the side column of **Marketplace** and in a band under the cards of **Discover**, presents the plugins that need a paid licence, what Free and Pro each give, and what happens when a licence ends. Today it holds one plugin, [Multi-user](multi-user.md). The page is shipped with Timon, so you can read it even when the catalog cannot be reached.

A Pro plugin's page is complete without a licence: what it adds, what it asks for, its screenshots and versions when the catalog has them. Only the download waits:

- without a licence, **Upgrade to Timon Pro** opens the plans on timon-ai.com in your browser, and **I have a licence** opens **Settings › License**, where you enter your key. Accounts that cannot manage the licence see the presentation without that button;
- with an active licence, the page offers **Install**, or says **Coming soon** while the catalog does not offer the plugin yet.

When the download is refused, Timon says why and what to do: activate your licence, renew it, or look at the plans. If Timon is offline and cannot refresh your licence, it says so: your licence is not rejected, try again once the connection is back. Updating a Pro plugin follows the same rule as installing it; **Revert to** downloads nothing. The command line follows the same rules.

If a licence ends, Multi-user stops and the team's accounts are suspended, never deleted: see [Without it](multi-user.md#without-it).

## Uninstall a plugin

A superadmin signed in to the app finds **Uninstall** at the bottom of the plugin's **Settings** tab. Timon first lists what goes with it, what is withdrawn and what is kept, naming the connectors your agents lose (with the agents that hold them) and the skills that stay, and removes nothing until you confirm. A Timon module, or a plugin shipped with Timon, can only be turned off.

Turning a plugin off asks first only when your agents would lose a connector. A connector attached on the plugin's request is removed, and turning the plugin on again does not bring it back; a server the plugin runs itself stops answering while it is off. Skills stay.

Uninstalling keeps the plugin's data and settings: you find them again if you reinstall it. The plugin loses its access to your secrets, websites, accounts and missions, and its webhook secrets and connection keys are deleted. The agents it created stay; its routines and triggers are switched off. A program you allowed for one of its providers stays in the list of allowed programs (`pluginPolicy.exec.allow` in `timon.config.json`): remove it there if nothing else needs it.

## Install a plugin

Only a superadmin signed in to the app sees the **Install** button. An agent never installs a plugin: it can search the catalog and read a plugin's page, then it sends you to **Marketplace**, or gives you the command to run yourself.

When you click **Install**, Timon downloads the plugin and checks that it is exactly the one the signed catalog announces. A plugin that does not match is thrown away before anything is written. Then the consent sheet opens, the same sheet as for a plugin you install from your computer, with more facts from the catalog:

- the publisher and the trust level;
- the checks the plugin passed;
- the permissions it asks for, in plain words, the sensitive ones first;
- for a bundle, the other plugins it brings from the catalog, which you confirm with it.

A Community plugin is marked **Unverified** on the sheet: Timon checked it automatically and signed it, but nobody at Timon reviewed it. When it asks for a sensitive permission — one that acts on your work rather than only reading it — the sheet lists those permissions apart, and **Install** stays off until you tick the box accepting them. The same goes for a Community plugin a bundle brings. Official and Verified plugins only carry their badge.

Nothing is installed until you confirm. Programs the plugin launches and secrets it names are granted afterwards, from the **Permissions** tab of its page.

A version that needs a newer Timon than yours is not offered: the page says **Requires a Timon newer than** your version. Update Timon first.

## Updates

Timon compares the plugins you installed from the catalog with the catalog about a minute after it starts, then every 6 hours. When newer versions appear, you get **one** notification that lists them all, and **Installed**, in the side column, shows how many are waiting. You are not told twice about the same versions.

- Only a plugin installed from the catalog is compared. A plugin installed from a file or a folder is not, even if the catalog signed it.
- Only a version Timon can run is offered. One that needs a newer Timon, or a Node.js version Timon does not run plugins on, is not. A version withdrawn by its publisher or revoked by Timon is not offered either.
- The **Plugin update channel** setting of the **Plugin catalog** plugin chooses between released versions only (`stable`, the default) and pre-releases as well (`beta`).

Updates are **manual**: nothing is installed until you confirm it, on the consent sheet. The sheet names the publisher and their trust level (Official, Verified or Community), as at install, and lists what the plugin may do in plain words. An update that asks for more than you agreed to — a new permission, a new network host, a new program, a new secret, or taking over the whole screen — says so first. An update keeps the plugin's data, settings and grants, and applies without restarting Timon.

## Go back to the previous version

Timon keeps the version an update replaced, one per plugin. To put it back, open the **Versions** tab of the plugin's page and click **Revert to**, or run `timon plugin rollback <id>`. The plugin comes back with its data and settings. A version you went back from is never installed again by itself: it waits until you update by hand.

## Revoked plugins

Timon can revoke a plugin of the catalog, for example when a version turns out to be malicious. It keeps a signed list of revoked plugins: it reads the last copy it received when it starts, then asks for a newer one every 6 hours.

A revoked plugin stops at once, without a restart: its pages, widgets and routes disappear, and the reason Timon gives shows in red. It stays installed and **its data is kept**: if the revocation is lifted, it runs again by itself. You get one notification per batch of revoked plugins, with the command that uninstalls each one (`timon plugin remove <npm name>`). Nothing is uninstalled for you.

- The list also reaches a plugin installed from a file or a folder when the catalog signed it. A plugin the catalog never signed, or one you load unsigned in developer mode, is never affected.
- Timon asks for the list only while at least one installed plugin comes from the catalog, even if you turned the **Plugin catalog** plugin off.
- Offline, the last list received stays applied. If Timon has not received a current list for more than 30 days, it warns you with a notification; the list still applies. Set `TIMON_MARKETPLACE_REVOCATION_STALE_DAYS` in the environment or in the `settings` section of `timon.config.json` to change that delay.

## From the command line

With Timon running, the catalog is also reachable from a terminal on the computer that runs Timon:

```bash
timon plugin search kanban            # search the catalog
timon plugin info kanban-stats        # its page: publisher, permissions, versions
timon plugin install kanban-stats     # or kanban-stats@1.4.1, or --channel beta
timon plugin outdated                 # updates offered for what you installed from it
timon plugin update kanban-stats      # or --all
timon plugin rollback kanban-stats    # put back the version the last update replaced
```

The terminal shows the same facts as the consent sheet and asks before installing anything. `--yes` skips the question, except for an update that asks for more than you agreed to: that one is always asked. A Community plugin is shown as **UNVERIFIED**; if it asks for a sensitive permission, the terminal asks a second time, and `--yes` alone installs nothing: add `--accept-unreviewed` once you have read those permissions. When the catalog cannot be reached, or the **Plugin catalog** plugin is off, the command says so in one sentence. A `timon plugin install` started by an agent in a mission is refused.

## What the catalog learns

Browsing the catalog sends no account and no identifier of yours: Timon downloads the signed list of plugins and the pages you open. Downloading a Timon Pro plugin is the exception: your licence goes with that one request, so the catalog can check it. A catalog set by your organisation with `TIMON_MARKETPLACE_URL` never receives it. If you share [usage statistics](privacy.md), Timon also counts each install and uninstall of a catalog plugin, by its name and version only, without the random identifier of your installation. Turn statistics off and nothing is counted.

## For plugin authors

How your plugin reads on its card and its page comes from its manifest's [presentation fields](../plugins/manifest.md#presentation) and its README; the category it is listed in comes from `categories`, one of the [categories Timon knows](../plugins/manifest.md#categories). Publishing to the catalog is described in [Publishing](../plugins/publishing.md).
