---
title: Project sharing
description: Name the members of each project, by account or by group, and let Timon refuse everyone else.
---

# Project sharing

On an install with several accounts, a plugin that serves the accounts can share each project with part of the team. Alice and Bob work on X, Bob alone works on Y, Chloe stays outside: Alice never learns that Y exists, Chloe reaches neither.

The plugin names the members. Timon keeps the decision and refuses at its own doors. This page is the contract between the two.

## Roles and actions

A member holds one role on a project. Each role allows a fixed set of actions:

| Role | `view` | `edit` | `launch` | `approve` | `administer` | `share` |
| --- | --- | --- | --- | --- | --- | --- |
| `reader` | ✓ | | | | | |
| `contributor` | ✓ | ✓ | ✓ | | | |
| `manager` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |

- `view`: the project, its shared board, its ideas and its activity.
- `edit`: create and change shared cards and ideas.
- `launch`: start missions and tasks on the project.
- `approve`: approve a review, a merge, or a card raised by its missions.
- `administer`: change its name, working directory and task roles, or delete it.
- `share`: add, remove or change its members.

Read the matrix from Timon with `ctx.projectMembership.roles()` rather than copying it.

A role on a project adds up with the account's rights: editing a card of X needs both the account's right to write on the board and a role on X that allows `edit`. Neither is enough alone.

## How Timon decides

For an account and a project, in this order:

1. The install is not members-only yet: the project role decides nothing, the account's rights alone apply (`via: 'open'`).
2. No account behind the caller (the operator's command line, a plugin job), or a superadmin account, its missions included: every project (`operator`).
3. The account holds `projects:access:all`: every project, as a manager (`all`).
4. The account registered the project: manager (`owner`).
5. Your source names the account on the project: that role, the highest if you name it several times (`member`).
6. Anything else: refused.

A mission reaches the projects of the account that launched it, never more. What the mission may do there stays capped by its own token.

A caller who may not see a project gets the same `404` as a project that does not exist. A member whose role is too low gets a `403` with the code `project_role_denied`.

## Naming the members

Declare the sensitive permission `projects:membership-source` (signed plugins only, `apiVersion: 31`) and register one function:

```js
const members = ctx.projectMembership.register((userId) => {
  // Direct memberships and those of the account's groups, already resolved.
  return ctx.sql.prepare(`
    SELECT project, role FROM project_members WHERE user_id = ?
    UNION ALL
    SELECT m.project, m.role FROM project_members m JOIN group_members g ON g.group_id = m.group_id
    WHERE g.user_id = ?`).all(userId, userId);
});

members.invalidate(userId);   // after a member, a group or a role changed; without an id, for every account
```

- The function answers synchronously, from your own data. Timon caches the answer until you call `invalidate`: call it on every change, or a removed member keeps access until the daemon restarts.
- Entries that are not `{ project, role }` with a known role are ignored. A function that throws gives no membership at all.
- One plugin holds the source at a time, until it is unloaded.
- `ctx.projectMembership.access(userId, project)` answers how Timon decides now, for an account of the install. Check `actions.includes('share')` before letting a manager change the members of their project.
- `ctx.projectMembership.enforced()` says whether the install is members-only.
- `PluginProject.ownerUserId` names the account that registered a project, or `null`.

## Members only, for good

The first `register` switches the install to members-only, and it stays so: if your plugin is later disabled or fails to load, accounts other than superadmins keep only the projects they registered, never every project.

An install that existed before your plugin let every account see every project. Give the existing accounts their memberships **before** your first `register`, or they lose those projects at once. For example, make every active account a `contributor` of every project that exists, then let the managers narrow it:

```js
if (!ctx.projectMembership.enforced()) {
  // seed your own table from ctx.accountProvider.list() and ctx.projects.list()
}
ctx.projectMembership.register(answer);
```

## Where Timon applies it

Today, Timon applies it at these doors:

- **The project lists.** The list of projects, the projects of each pole and the projects' activity show an account only the projects it reaches. Chloe gets an empty list, Alice gets X, Bob gets X and Y.
- **The routes of one project** (its details, task roles, card delay, extra folders, usage, removal, memory, index watcher, containers) refuse a caller outside its members.
- **The project's agents.** An agent belongs to the project its settings name, or to the registered project whose folder holds its working directory. The agents list, the active agents, the trash, a pole's lead, the agents a provider page lists as its users and the agents offered to learn from a browser recording leave out the agents of projects the account does not reach. Every route about one of those agents (settings, identity documents, memory, files, skills) answers like an unknown agent, and launching one needs the `launch` action. An agent attached to no project stays visible to everyone.
- **Folders.** A working directory or an extra folder given to a project or an agent may not hold, sit inside or equal the folder of a project the account may not edit: the request is refused without naming that project. Moving an agent, pinning it to a task role, making it a pole's lead or reporting to it follows the same rule as seeing it.
- **Memory.** The memory overview, the search, the rules list and the curation journal leave out what is about a project the account does not reach, or about one of its agents. Writing a rule, deciding a proposal or attaching a skill there needs the `edit` action. Global rules stay visible to everyone.
- **`ctx.projects` in a request.** `list()` and `workspaces()` leave out the projects the account does not reach (and a pole's lead from one of them), `get()` answers `undefined` and the other methods throw `not_found`, as for a slug nobody registered. `update()` and `setRole()` also need the `administer` action, and `setRole()` refuses an agent the account does not see. A background job acts for no account: it sees every project, and still edits only the projects your plugin registered.
- **`ctx.agents`, `ctx.agentDocs` and `ctx.memory` in a request** follow the same rules as the routes: an agent, a rule or a memory file of a project the account does not reach answers `not_found`, a role too low answers `forbidden`. A background job is not bounded by project sharing; it stays bounded to what your plugin created.
- **The Kanban board and the TO DO ideas.** A card or an idea of a project belongs to the project: every member reads it, whoever created it, and it keeps its author. A card's project is its own, else its agent's. Writing asks the role, after the account's Kanban right:
  - `edit`: change, close, block or delete a card or an idea, attach a file, file an idea, link a card to an idea;
  - `launch`: create a card, retry it, put it back in the queue, give it to another agent, promote an idea, hand an idea to the project's orchestrator;
  - `approve`: record a merge (a merge sha, a review verdict).

  A card or an idea with no project, or whose project nobody registered, stays its author's. An account removed from a project loses its cards and ideas there, its own included; they stay in the project's history. A read-all right (`tasks:read:all`, `project_todo:read:all`, `pipelines:read:all`) stops at the projects the account reaches: it never shows a card of Y to someone outside Y. A series and the landing of a job stay their pilot's: a card shared through its project does not open them.
- **Pipelines.** A pipeline works on the projects of its steps' agents. The members of X see a pipeline whose every step works on X; one with a step on Y, or on no project, stays its owner's. Changing it needs `edit` on each of its projects, and a teammate never takes it out of the projects it already had; running it needs `launch`. A run is readable by whoever sees all its cards, and its status leaves out the steps the reader may not see.
- **`ctx.kanban`, `ctx.todos` and `ctx.pipelines` in a request.** The same roles, for the user of the request: a reader's write throws `forbidden`, a project out of reach `not_found`. A background job acts for no account and is not bounded by the roles.
- **Conversations.** A mission works on the project of its card, else the project of its working folder, else its agent's. Sharing only bounds what an account already reads: its own conversations, and everyone's with a read-all right (`missions:read:all`). Neither reaches a project the account is not a member of: the conversation list, a conversation opened by its id, the search, the activity strip, the statistics and the usage charts leave them out. A conversation stays private to its owner inside a shared project.
- **Notifications and messages between agents.** A notification about a card or a mission of a project the account does not reach is left out of its list, its counters and its push notifications. A message between two agents is visible only when both agents' projects are.
- **Live updates.** The event stream sends an account only the events of the missions, cards, notifications and forge proposals it may read; a project it leaves stops reaching it within a few seconds.
- **After a removal.** An account taken out of a project, or lowered to reader, stops working there: its running missions on the project stop, its queued cards there are blocked with the reason on the card, and a routine or a trigger of that account no longer starts work on the project. While no plugin names the members (a restart, an update of the membership plugin), that work waits one minute instead of stopping.
- **`ctx.missions`, `ctx.series`, `ctx.chat` and `ctx.agents.export` in a request** follow the same rules. `ctx.missions.spawn` and `fork` need the `launch` action on the target agent's project: `not_found` for a project out of reach, `forbidden` for a reader.

A refusal by role answers `403` with the code `project_role_denied`; a project out of reach answers `404`, and an unknown project named in a request lists only the projects the caller may see.

Read your plugin's own data with the same rule: a route of your plugin that shows something about a project checks `ctx.projectMembership.access` first.
