---
title: Several accounts
---

Timon is built for one person: Free gives every feature and plugin to **one account**, the administrator created at the first run (replacing the whole interface with a third-party layout, White Label, needs a licence that includes it). Letting other people sign in to the same Timon is the job of **Multi-user**, a separate plugin reserved for a **pro licence**. Timon itself does not invite, add or organise accounts.

**Marketplace → Timon Pro** presents it, with what Free and Pro each give; once your licence is active it is installed from there (see [Timon Pro](find-and-install-plugins.md#timon-pro)).

## With Multi-user

Once your pro licence is active and Multi-user is installed and on, its **Team** page appears in the menu. From there an administrator invites people, sorts them into groups, decides what each group may do and reads the activity log. See [Marketplace](plugins-gallery.md) to turn it on or off.

Each person keeps their own missions, projects and settings; what they may see beyond their own work is what their groups allow.

### Shared projects

When Multi-user shares a project with some accounts, as readers, contributors or managers, the project is theirs together: its Kanban cards, its TO DO ideas and its pipelines are visible to every member, whoever created them, and each member acts on them as their role allows (see [Share a project's board](kanban.md#share-a-projects-board)). The other accounts do not see the project at all. Plugin authors: [Project sharing](../plugins/project-sharing.md).

Conversations stay private even inside a shared project: a teammate who reads a Kanban card does not read the conversation of the mission behind it. Its owner can [share one conversation read-only](missions.md#sharing-a-conversation) with a teammate, and withdraw it.

Accepting an invitation asks for a code, as the first account's setup does: once the invited person has chosen their password, Timon mails a code to the invited address, and the app opens only after they type it (it needs an internet connection). Until then, reloading the page or signing in again brings them back to the code; **Sign out** leaves it.

An invitation link works as a password until it is used: send it to that person only. As soon as the invitation page opens, Timon takes the invitation out of the address bar, so it does not stay in the browser's history or in an address copied from the page.

The address of an account created from the Team page is not confirmed either: nobody proved they read it. Its owner confirms it from **Profile**, under **Sign-in email**, with **Confirm your address** › **Send the code** (it needs an internet connection; a card at the bottom left of the app reminds them); until then, **Forgot password** cannot send them a code, and an administrator resets their password from the Team page. The same applies after anyone changes their sign-in email.

### When the code cannot arrive

On a machine without internet, or while Timon's email service is down, the code never reaches the person, and an invited person stays on the code screen. An administrator can vouch for the address instead: on the Team page, **Users**, the member's row says **Address not confirmed**; choose **Confirm** next to it. The person's next page load opens the app in full. Do it only for an address you know belongs to that person: the action is written to the activity log under your name. It does not register the address with Timon's email service, so **Forgot password** still cannot send that person a code until they confirm the address themselves from **Profile**; until then, reset their password from the Team page. An administrator's own address is always confirmed with its code.

### What permissions do not cover

Every mission runs under the same operating-system account as Timon itself, whoever started it. Permissions decide what a person may do through Timon's screens, commands and tools; against the files of the machine, what protects Timon and you is the [mission isolation](mission-isolation.md).

A mission started by an account that is not a superadmin therefore runs **confined** ([Missions of other accounts](mission-isolation.md#missions-of-other-accounts)): your home folder and the other projects are closed to it, it gets no full access and no Unix socket, and it runs on a subscription account of its own, never on this computer's sign-in of its AI CLI. So do the missions it delegates, its Kanban tasks and its routines. It depends on the system:

- **Linux 6.2 or later with Landlock, and macOS**: those missions are confined. Before Linux 6.12, and on macOS, a confined mission can still send signals to the other programs of the computer.
- **Windows, Linux without Landlock, Linux older than 6.2, or the isolation mode set to Off**: Timon cannot confine them, so it refuses to start them. Only superadmins can start missions there.

**Settings › Security**, row **Other accounts' missions**, says which case applies. A confined mission still reaches the network, and Timon's interface with the permissions of the account that started it.

Even confined, a mission writes the projects it works on: what it leaves there runs later with the rights of whoever runs it. Review the changes of missions started by other accounts before you run them, and give each account its own [subscription accounts](subscription-accounts.md).

### Who pays for a member's missions

The Claude or Codex sign-in of the computer that runs Timon is the subscription of whoever signed it in. A member's mission never runs on it by default: it runs on a [subscription account](subscription-accounts.md) of their own or one an administrator assigned to them, and is refused otherwise, with a message saying what to do. This holds for their conversations, their Kanban tasks (checked when the task starts, not when it was planned), their routines and the jobs of a plugin they allowed to start missions. To let members use the computer's sign-in, an administrator turns on **Members can use this computer's AI sign-in** (**Settings → Missions → Permissions**, `TIMON_MEMBERS_USE_HOST_SIGNIN`); turning it off again stops their conversations on that sign-in at their next turn. Providers that take no subscription account (an API key, a local model) are not concerned: whoever may use the provider runs on how the administrator set it up.

This setting only matters where members' missions are trusted (`host.isolation.accounts` set to `trusted` in `timon.config.json`). A [confined](#what-permissions-do-not-cover) mission never runs on the computer's sign-in, whatever the setting says: with the default configuration, each member needs a subscription account of their own or one assigned to them.

When you update an installation where members already ran missions on the computer's sign-in, the setting is turned on once; turn it off whenever you are ready. Unless members are trusted, they still need their own subscription accounts, as above.

### Sharing one browser

Several people can sign in in turn on the same browser. **Sign out** forgets what Timon kept for you in that browser: composer drafts, the prompts the arrow key recalls, attachments waiting to be sent, queued messages, answers being typed in a form, and the model or subscription account picked for an agent. When someone signs in where another person left without signing out (their session expired, for example), the same things are forgotten before the app opens. The browser's preferences (theme, language, dictation, layout) are kept. Timon cannot clear what the browser itself keeps, such as its history, saved passwords and downloads: on a shared computer, give each person their own profile of the operating system or of the browser.

## What Multi-user guarantees, and what it does not

Take Alice and Bob, who work together on project X, Bob, who also runs project Y alone, and Chloe, who holds the same permissions but belongs to no project. Once Multi-user shares X with Alice and Bob:

- Bob sees the Kanban cards and TO DO ideas of X, Alice's included, and edits them as his role allows. The conversation of the mission working on Alice's card stays hers.
- Alice does not learn that Y exists: not in the project list, the agents, the board, the notebook, the memory, the activity or the live updates. A page of Y answers her as if the project did not exist. Her agents read no further than she does: the Timon tools they call answer with her access.
- Chloe sees and receives nothing of X, although her permissions are the same: permissions say what someone may do, a project's members say where.
- Once Bob leaves X, what he had open or queued there ends (see [When an access is removed](#when-an-access-is-removed)), his work on Y goes on, and X keeps what he did.
- If the licence ends or Multi-user stops, only the administrator keeps working, and every access comes back unchanged with them.

An automated test plays this scenario on every change to Timon. These guarantees hold inside Timon; they do not make a shared computer safe for people who must not trust each other:

- The administrator, and whoever operates the computer that runs Timon, can see everything.
- Every mission runs under the same operating-system account. What keeps a member's mission out of your files is its confinement, and that depends on the system ([What permissions do not cover](#what-permissions-do-not-cover)). A confined mission still reaches the network, and what it writes in a project runs later with the rights of whoever runs it.
- A plugin that runs inside Timon has Timon's access: its signature says who published it, not what it does. Install only plugins you trust.
- The browser keeps what Timon cannot clear ([Sharing one browser](#sharing-one-browser)).
- A conversation can be [shared read-only](missions.md#sharing-a-conversation) through the API only for now: the app has no button for it yet.

For clients or contractors who must not know about each other, give each group its own Timon, under its own operating-system account or on its own machine.

## When an access is removed

Disabling an account, taking a permission away from its group, or losing the pro licence takes effect on what is already running, not only at the next sign-in:

- **Open screens and connections.** The account's live updates, web terminals and Chrome extension connections close at once when the account is disabled, and within 15 seconds when a permission or the licence changes. The browser then signs in again, or sees only what is still allowed.
- **Running missions.** A disabled account's missions stop at once. A suspended account's missions (licence ended, Multi-user turned off) stop after one minute, so that restarting Multi-user does not cut them. A stopped mission keeps its history.
- **Planned work.** A task queued in the Kanban or created by a routine runs only if its account may still run it at that moment: a disabled account's task, or one whose account lost **Create and update Kanban tasks** (`kanban:write`), is blocked with the reason on its card; a suspended account's task waits until access comes back. Triggers check the rights of their account each time they fire.
- **Shared projects.** An account taken out of a shared project, or lowered to reader, stops working there at once: its running missions on the project stop, its queued cards there are blocked with the reason on the card, and its routines and triggers no longer start work on the project. Its conversations, notifications and live updates about the project disappear from its screens within a few seconds; they stay in the project's history.
- **Account administration.** Inviting, disabling or editing accounts on the Team page is done by a person: a mission, even one started by the administrator, and the CLI's daemon token are refused.

## Access to the Providers screen

**Settings → AI models → Providers** is offered to the other accounts at one of three levels, chosen for each permission set on the Team page (**Permissions**, then **Providers screen**):

| Level | What the account sees and does |
|---|---|
| **Full access** | Like the superadmin: every section of a provider's page (Connection, API key, Models, Program, its own settings), adding and removing providers, switching them on and off. The Program section decides which program Timon runs on this machine: give this level only to people you would let do that. Setting or removing the program's path stays the superadmin's, signed in to the app. |
| **Own accounts only** | The list of providers, read only, and on a provider's page the **Connection** section with **its own** [subscription accounts](./subscription-accounts.md): add one, sign it in, rename it, delete it. Nothing else: no program, API key, settings, models, on/off switch or new provider. |
| **Hidden** | The screen does not appear: no tab, no settings search result, no link from a notification. |

The superadmin always has full access. An account in several groups gets the widest level any of them gives. The **Employee** permission set a new installation starts with gives **Own accounts only**, the level we recommend for a new account; a permission set you create gives **Hidden** until you pick another level.

When you update an installation whose accounts managed their own subscription accounts before these levels existed, every permission set that said nothing about providers is given **Own accounts only** once, so nobody loses what they had. Change it afterwards as you wish.

## Without it

If the licence ends, or Multi-user is removed or turned off, **only the administrator keeps access**. The other accounts are suspended, never deleted: they cannot sign in and their running missions stop, but their missions' history, settings and data stay where they are. The administrator sees a card explaining why. Access comes back, unchanged, as soon as the pro licence and Multi-user are both there again.

## Upgrading an installation that already has several accounts

Earlier versions of Timon managed roles, groups and invitations themselves. When this version first starts, it keeps all of them aside, in a file of its data directory that only your own account can read, and Multi-user picks them up when it first starts. Nothing is lost if you update Timon before installing Multi-user: until then, the other accounts are suspended as described above.

## Recovering an account from the command line

Two commands stay in Timon, for the operator of the machine, with or without Multi-user:

```bash
timon user list
timon user reset-password <email-or-id>
```

The second prints a temporary password once; hand it over yourself. See the [command-line reference](cli-reference.md).
