---
title: Administration and system
sidebar_position: 13.8
---

A plugin can look after the installation itself: the vault, accounts, plugins, backups, the project browsers, the machine's health. Requires `apiVersion: 10`. **Every permission on this page is sensitive except `docs:read` and `license:read`**: `timon plugin add` names them apart before you confirm the install, and a plugin that asks for one should say why.

All calls run with the rights of the account that makes the request, never more. Called outside a request (a background job), the plugin acts as itself and gets only what is said below. Errors carry a `code`: `invalid`, `not_found`, `conflict`, `forbidden` or `unavailable` (`PluginAdminError`); a refused caller gets a `PluginCallerError`, a permission missing from the manifest a `PluginPermissionError`. Every change made this way leaves a line in the audit log naming the plugin and the account.

| Permission | Surface |
| --- | --- |
| `secrets:list` | `ctx.secrets.list()` — names, modes and grants, never a value |
| `secrets:manage` | `ctx.secrets.set / grant / revoke` |
| `secrets:broker` + `http:outbound` | `ctx.secrets.httpCall()` — an HTTP call under a brokered identity |
| `accounts:read`, `accounts:manage` | `ctx.users`, `ctx.backendAccounts` |
| `accounts:act-for` | `ctx.accountLinks` — act for one account a superadmin linked ([below](#acting-for-a-linked-account)) |
| `plugins:read`, `plugins:manage` | `ctx.plugins.list / setEnabled`, `ctx.modules.list` |
| `system:read`, `system:logs` | `ctx.system.health / doctor`, `ctx.system.logs` |
| `backup:read`, `backup:manage` | `ctx.backup.status / enable` |
| `browser:read`, `browser:manage` | `ctx.browser.list / status / start / stop` |
| `docs:read` | `ctx.docs.search / read` |
| `license:read` | `ctx.license.edition()` |

A `:manage` permission covers its `:read`.

## Secrets

Nothing here returns a value. `ctx.secrets.get` (permission `secrets:read`) still only returns what was granted to your plugin.

```js
const known = await ctx.secrets.list();                       // account needs secrets:manage
await ctx.secrets.set({ name: 'CRM_TOKEN', value });          // creates; nobody can read it until a person grants it
await ctx.secrets.grant('CRM_TOKEN', 'agent:support');         // a superadmin's request only
const res = await ctx.secrets.httpCall({ identity: 'CRM_API', path: '/v1/contacts' });
```

- `list` in a request shows the whole vault to an account that manages secrets. In a job it shows the secrets your plugin deposited and the ones granted to it.
- `set` creates a name that does not exist yet, with **no grant**. It changes an existing secret only if your plugin created it, or if the request comes from a superadmin. A name held at several scopes answers `conflict`: use the Secrets page.
- `grant` and `revoke` are a superadmin's, in a request: a job and a plain account are refused. `scope` is `project:<slug>` or `agent:<name>`. A plugin never grants `global` nor `agent:plugin:…`, since either would let a plugin read a value it was not given, nor `backend:<id>`. `revoke` takes any scope but `backend:<id>`: a key reserved to a backend stays reserved unless an administrator changes it on the Secrets page.
- `httpCall` acts as the agent `plugin:<your id>` and also needs `http:outbound` in the manifest. The identity must be a brokered secret granted to your plugin by name (`agent:plugin:<id>`); a `global` grant does not reach plugins. The target must be both among the identity's hosts and allowed for your plugin (`pluginPolicy.http.allow`, or `pluginPolicy.http.byPlugin` under your ID), the same rule `ctx.fetch` obeys: the operator allows the host once for both, or ticks it on the install sheet when your manifest [declares it](secrets.md#name-what-you-will-ask-for). Redirects are returned, never followed, the value is masked in the answer and every call is journalled. Fields: `identity`, `path`, optional `method`, `host`, `headers`, `body`. The answer is `{ status, body, host }`. A refusal has `code` `forbidden`/`not_found`/`invalid` and a `reason` (`no-grant`, `host-denied`, `policy-denied`, `unknown-identity`…).

## Accounts

A superadmin's request only — a call triggered by a signed webhook or an event, which runs as an account but never as a superadmin, is refused too. A job, an anonymous request and any other account — even one holding every right — are refused.

```js
const users = await ctx.users.list();
await ctx.users.setStatus(id, 'disabled');          // revokes sessions and tokens
await ctx.backendAccounts.grant(accountId, [userId]); // who may use a subscription account
```

What you do not get, on purpose: no credential ever comes back; no account can be created, invited, promoted or have its password reset; and the status of a superadmin cannot be changed.

Timon itself has no roles or groups to arrange: who may do what on an install with several accounts is decided by the plugin that serves those accounts, through `ctx.permissionSource` (below).

## Adding accounts

A plugin that manages a team's accounts — invitations, sign-ups, a directory — declares the sensitive permission `accounts:provision` and receives `ctx.accountProvider`. Only a signed plugin gets it, and one plugin at a time: the first to call it holds it until it is unloaded; another one is refused with `code: 'held'`.

```js
const account = ctx.accountProvider.provision({ email, name, password });   // status 'active' by default, or 'invited'
ctx.accountProvider.openSession(account.id, req, res);                       // sets the session cookie, as a login does
const stop = ctx.accountProvider.onAccountChanged(({ userId, status, previous }) => { /* tidy your own tables */ });
```

- Timon creates the account itself: it hashes the password (at least 8 characters), checks that the e-mail is free, and applies what the licence allows. `provision` never creates a superadmin.
- `openSession` opens a session only for an active account that is not a superadmin. When the account's address was never confirmed by a mailed code (every account `provision` creates), the session is limited: until its owner types the code Timon mails them, it reaches only the code screen, even after a reload or a new sign-in. An invitation page needs nothing else: Timon's own page shows the code once your accept route answers.
- Each creation and each session opened writes a line in the audit log, under `plugin:<your id>`.
- Errors carry a `code`: `not_trusted`, `held`, `invalid`, `duplicate` or `refused` (the licence, for example).
- A signed plugin that declares the permission holds the provider as soon as it starts, not at its first call.
- `list()`, `get(id)` and `findByEmail(email)` read the install's accounts, superadmins included. No password hash or address ever comes back.
- `update(id, { name, password, status })` changes an account that is not a superadmin: Timon hashes the new password and closes that account's other sessions, `status: 'disabled'` closes them all, and `'active'` checks the licence again. A superadmin is refused whole, and no plugin can make an account superadmin.
- Each account read carries `emailUnverified`: `true` while its address waits for the code Timon mails (absent on an older Timon). `confirmEmail(id)` confirms it by hand, for when that code cannot arrive (no internet, mail service down): the account's sessions stop being limited to the code screen. Offer it to a superadmin only, as a person's gesture: Timon writes `user.email_confirmed_by_admin` in the audit log, under `plugin:<your id>` and the account of the request. An address already confirmed is left as it is; a superadmin's is refused (`refused`), as an unknown id is (`invalid`). Timon's mail service is not told, so a reset code by email stays refused for that address until its owner confirms it with a code. Both arrived with API 27: declare `apiVersion: 27`, or check `typeof ctx.accountProvider.confirmEmail === 'function'`.
- `audit(action, target)` writes a line in the audit log under `plugin:<your id>`, for the account of the current request. `auditLog(limit)` reads the latest lines back, newest first (at most 1000).
- `GET /api/auth/account-provider` tells a visitor without a session which plugin holds the provider, so an invitation page knows whose public routes to call.
- `ctx.accountProvider.readLegacy(table)` reads, whole, one of the account tables Timon kept before accounts moved to a plugin (`roles`, `role_permissions`, `user_roles`, `groups`, `group_roles`, `user_groups`, `invitations`), so the plugin can copy them into its own database once. Timon no longer has these tables: when it updates, it keeps their rows in a file of its home that only its own account can read, and `readLegacy` reads them from there. On an install that never had them, it returns `[]`.
- Accounts beyond the first superadmin need a pro licence and an account provider plugin. Without either, they are suspended, never deleted: they cannot sign in, their data stay, and the superadmin gets a card saying why. They get their access back as soon as both are there.

### The people directory (API 20)

When a superadmin shares a subscription account in **Settings → Providers**, the people they can pick come from `GET /api/users/directory`. By default Timon lists every account of the install. The plugin that holds the provider can serve that list instead, to leave out people or name them its own way:

```js
const stop = ctx.accountProvider.serveDirectory(({ userId }) =>
  myTeam.membersVisibleTo(userId).map((m) => ({ id: m.accountId, name: m.displayName })),
);
```

- Timon keeps the route and its check: only a superadmin (or the CLI's daemon token) reads it, and your function is never called for anyone else. `userId` is the account behind the request, `null` when it carries none.
- Your function runs on each request and must answer synchronously, with an array of `{ id, name }`.
- Timon keeps only the entries whose `id` is an account of the install, once each, in your order, and sends nothing but `id` and `name`. A name that is not a non-empty string of at most 200 characters is replaced by the account's own. You can leave people out or rename them; you cannot add anyone.
- If your function throws or returns something other than an array, Timon answers with every account, as if you served nothing.
- A new call replaces the previous one; `stop()` gives the list back to Timon. Unloading the plugin does too.
- A Timon older than API 20 has no `serveDirectory`: declare `apiVersion: 20`, or check `typeof ctx.accountProvider.serveDirectory === 'function'`.

## Providing the accounts' rights

A plugin that keeps roles and groups in its own database tells Timon which rights each account holds. It declares the sensitive permission `accounts:permissions-source` and registers one function:

```js
const rights = ctx.permissionSource.register((userId) => {
  return ctx.sql.prepare('SELECT permission FROM grants WHERE user_id = ?').all(userId).map((row) => row.permission);
});
rights.invalidate(userId);   // after a change of role or group; without an id, for every account
```

- Timon keeps checking the rights itself: the function only answers the question, synchronously.
- The answer is cached until you call `invalidate`. A function that throws grants nothing.
- A superadmin keeps every right, whatever the function answers.
- Only a signed plugin gets it, one at a time; it is released when the plugin is unloaded. Without a source, an account that is not a superadmin holds no right at all: Timon keeps no roles or groups of its own.
- `ctx.permissionSource.catalog()` lists the rights a role can grant on this install: the checks Timon runs, then the pages, widgets and plugins that are active. Build a role editor on it rather than on a list of your own.
- Since `apiVersion: 16`, the catalogue also has `choices`: actions that are levels of one thing, to offer as one pick rather than a checkbox each. The first is `providers` (the Providers screen): options `full` (grants `providers:manage`), `accounts` (`providers:accounts`) and `none` (no grant). Options go from the widest to the narrowest; the role's current option is the first whose `grants` it holds, the last otherwise; picking one removes the grants of the others and adds its own. The actions stay in `actions` too, so an editor that ignores `choices` still offers them.

## Acting for a linked account

A plugin that serves other machines (a fleet, a federation) sometimes has to act on this machine for one of its accounts while that person is not signed in here: answer a question their agent asks, stop or talk to one of their missions, start one, open a task. It declares the sensitive permission `accounts:act-for` (`apiVersion: 31`, signed plugins only), and a superadmin of this machine links the account first:

```js
// In a route a superadmin calls from their browser, on your plugin's page:
const link = await ctx.accountLinks.confirm({
  userId,                                   // the local account
  subject: `peer:${peerKey} remote:${remoteId}`,   // what the link stands for in your plugin
  actions: ['questions.resolve', 'missions.kill', 'kanban.add'],
  days: 30,                                 // 1 to 90
});

// Later, from your public route, a job or an event handler:
const acts = ctx.accountLinks.actFor(link.id);
await acts.questions.resolve(questionId, { answers: { 'Ship it?': 'Yes' } });
await acts.missions.kill(missionId);
await acts.kanban.add({ title: 'Fix the login page', agent: 'webapp.coder', project: 'webapp' });
```

- **Who confirms.** `confirm` works only in a request a superadmin made from a browser session of this machine. A paired device, a mission's token, the daemon token, an anonymous caller and a job are refused with `forbidden`. The account must be active and allowed to use your plugin.
- **What a link carries.** One account, one `subject` of yours (printable, one line, never a secret), a closed list of actions and a lifetime. Confirming the same account and subject again replaces the link with a new id: the previous one answers `link_revoked`. `revoke(linkId)` ends a link from anywhere. `list()` and `get(linkId)` read your links back with their `status`: `active`, `expired`, `revoked`, or `suspended` while the account cannot act here (disabled, deleted, or no longer allowed to use your plugin).
- **The actions.** `questions.resolve`, `missions.send`, `missions.kill`, `missions.spawn`, `kanban.add`. Each also needs the manifest permission its own facade needs (`questions:answer`, `missions:control`, `missions:spawn`, `kanban:write`), and `missions.spawn` and `kanban.add` need the account's own `missions:spawn` and `kanban:write` rights.
- **Only the account's own rows.** A mission, question or task of another account answers `not_found`, like one that does not exist, even when the linked account is a superadmin.
- **Nothing chosen by the caller.** A mission or a task opened through a link runs with its agent's own configuration. An extra field (`model`, `backend`, `permissionMode`, `allow`, `extraMcp`, `extraSkills`, `pipeline`, `mirror`…) is refused with `invalid`. A task still goes through the project's review chain. Missions and tasks that run take your plugin's spawn approval and quota, as a job's do.
- **The caller lends nothing.** `actFor` acts with the account's rights whoever calls: your public route (where you authenticated your peer yourself), a job, an event handler. A request carried by a mission's token or by the daemon token, or one made by another person, is refused with `forbidden`. It is no session: `ctx.user()` and `ctx.caller()` keep answering for the real caller.
- **Traces.** Every confirmation, revocation and action lands in the audit log under the account, with `plugin:<id>` as actor; writes carry `origin: { kind: 'plugin', id }` on their events.
- **Errors.** A refusal of the link throws an error named `PluginAccountLinkError` with a `code`: `invalid`, `forbidden`, `link_not_found`, `link_expired`, `link_revoked`, `account_inactive`, `action_not_granted`, `account_right_missing`. A refusal of the action itself is the matching facade's (`PluginQuestionError`, `PluginMissionError`, `PluginTaskError`).

## Plugins and modules

```js
const installed = await ctx.plugins.list();   // a request sees what its account may see; a job sees everything
const modules = await ctx.modules.list();
await ctx.plugins.setEnabled('@timon/telegram', false);
```

`setEnabled` needs the `plugins:manage` right on the account for a bundled module, and a superadmin for a third-party plugin. It is refused in a job and on your own plugin. Mind what that means: a plugin holding `plugins:manage`, in a request made by a superadmin, can switch off another third-party plugin, a monitoring plugin for instance. That is why `plugins:manage` is sensitive and why the operator reads it at install. Core modules cannot be switched off. Installing and removing plugins stays with the operator.

## System, backup, browser, docs, license

- `ctx.system.health()` — liveness, live missions, resource and memory figures. `doctor()` — the machine report (binaries, capabilities); a superadmin's request, or a job. From API 20 it also carries `terminal` (`available`, `reason`): whether the built-in terminal can start on this machine, and the loader's error when it cannot; an older daemon's report has no such field. `logs({ kind: 'daemon' | 'desktop', lines })` — the last lines, newest first, vault values masked, never the prompts log; a superadmin's request only, never a job.
- `ctx.backup.status()` and `enable()` (idempotent; there is no `disable`). Both are a superadmin's request, or a job: the status names where the archives of every account lie.
- `ctx.browser.list / status / start / stop(project)` — **deprecated.** It drove the per-project container browsers, which were removed: `list` returns an empty list, `status` and `stop` return `undefined`, and `start` is refused with `unavailable`. It stays so a plugin built against it keeps loading.
- `ctx.docs.search(query)` and `ctx.docs.read(route, heading?)` — this version's documentation, offline.
- `ctx.license.edition()` — `'lite'` or `'expert'`, and nothing else. Activating, installing or removing a licence is not available to plugins.
