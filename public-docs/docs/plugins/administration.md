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
| `accounts:act-for` | `ctx.accountLinks` — request a link to one account, then act for it once its holder accepts ([below](#acting-for-a-linked-account)) |
| `plugins:read`, `plugins:manage` | `ctx.plugins.list / setEnabled`, `ctx.modules.list` |
| `system:read`, `system:logs` | `ctx.system.health / doctor / remoteExecution`, `ctx.system.logs` |
| `backup:read`, `backup:manage` | `ctx.backup.status / enable` |
| `browser:read`, `browser:manage` | `ctx.browser.list / status / start / stop` |
| `docs:read` | `ctx.docs.search / read` |
| `license:read` | `ctx.license.edition()`, `ctx.license.entitled(feature)` |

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
- `grant` and `revoke` are a superadmin's, in a request: a job and a plain account are refused. `scope` is `project:<slug>` or `agent:<name>`. A plugin never grants `everyone` nor `plugin:…` (the older `global` and `agent:plugin:…` are refused the same), since either would let a plugin read a value it was not given, nor a condition such as `backend:<id>`. `revoke` takes any recipient but never lifts a condition: a key reserved to a backend, or with an expiry date, stays so unless an administrator changes it on the Secrets page.
- `httpCall` acts as the agent `plugin:<your id>` and also needs `http:outbound` in the manifest. The identity must be a brokered secret granted to your plugin by name (`plugin:<id>`); an `everyone` grant does not reach plugins. The target must be both among the identity's hosts and allowed for your plugin (`pluginPolicy.http.allow`, or `pluginPolicy.http.byPlugin` under your ID), the same rule `ctx.fetch` obeys: the operator allows the host once for both, or ticks it on the install sheet when your manifest [declares it](secrets.md#name-what-you-will-ask-for). Redirects are returned, never followed, the value is masked in the answer and every call is journalled. Fields: `identity`, `path`, optional `method`, `host`, `headers`, `body`. The answer is `{ status, body, host }`. A refusal has `code` `forbidden`/`not_found`/`invalid` and a `reason` (`no-grant`, `host-denied`, `policy-denied`, `unknown-identity`…).

## Accounts

A superadmin's request only — a call triggered by a signed webhook or an event, which runs as an account but never as a superadmin, is refused too. A job, an anonymous request and any other account — even one holding every right — are refused. The superadmin must be a person at a screen (`ctx.caller()` is `{ kind: 'person' }`): a request made by one of their missions, or with the CLI's daemon token, is refused as well.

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
- Accounts are a person's business. In a request made by a mission or with the daemon token, every call of `ctx.accountProvider` is refused (`refused`), and Timon answers `403` with `code: 'person_required'` on every route of the plugin before your handler runs. A signed-in person, an anonymous visitor on one of your `routes.publicPaths` (an invitation link) and your plugin's own background work are not affected.
- A signed plugin that declares the permission holds the provider as soon as it starts, not at its first call.
- `list()`, `get(id)` and `findByEmail(email)` read the install's accounts, superadmins included. No password hash or address ever comes back.
- `update(id, { name, password, status })` changes an account that is not a superadmin: Timon hashes the new password and closes that account's other sessions, `status: 'disabled'` closes them all, and `'active'` checks the licence again. A superadmin is refused whole, and no plugin can make an account superadmin.
- Each account read carries `emailUnverified`: `true` while its address waits for the code Timon mails (absent on an older Timon). `confirmEmail(id)` confirms it by hand, for when that code cannot arrive (no internet, mail service down): the account's sessions stop being limited to the code screen. Offer it to a superadmin only, as a person's gesture: Timon writes `user.email_confirmed_by_admin` in the audit log, under `plugin:<your id>` and the account of the request. An address already confirmed is left as it is; a superadmin's is refused (`refused`), as an unknown id is (`invalid`). Timon's mail service is not told, so a reset code by email stays refused for that address until its owner confirms it with a code. Both arrived with API 27: declare `apiVersion: 27`, or check `typeof ctx.accountProvider.confirmEmail === 'function'`.
- `audit(action, target)` writes a line in the audit log under `plugin:<your id>`, for the account of the current request. `auditLog(limit)` reads the latest lines back, newest first (at most 1000).
- `GET /api/auth/account-provider` tells a visitor without a session which plugin holds the provider, so an invitation page knows whose public routes to call, and how it reads an invitation (`inviteLookup`, below).

### Tracing a gesture and taking it up again (API 31)

One gesture of your plugin (an invitation issued then accepted, a member moved between groups) writes several lines: some in Timon's audit log, some in your own database. Give each call of the gesture the same operation id, and the log tells which lines belong together and whether the gesture finished:

```js
const operation = { operationId: `invitation:${invitation.id}` };
const account = ctx.accountProvider.provision({ email, name, password, status: 'invited' }, operation);
ctx.accountProvider.update(account.id, { password, status: 'active' }, operation);
ctx.accountProvider.openSession(account.id, req, res, operation);
ctx.accountProvider.audit('team.groups.set', `user:${account.id}`, {
  ...operation, before: { groups: ['support'] }, after: { groups: ['support', 'billing'] },
});
const lines = ctx.accountProvider.auditLog({ operationId: operation.operationId });
```

- `provision`, `update`, `openSession` and `confirmEmail` take `{ operationId }` as their last argument. An operation id is 1 to 64 letters, digits, `.`, `_`, `:` or `-`, starting with a letter or a digit, chosen by you: the id of your invitation or of your job. Never a secret, nor something made from one: an invitation's token, or its hash, is not an operation id.
- Timon's own lines keep what changed: `user.create` names the person who asked and what was created, `user.rename` and `user.enable` / `user.disable` keep the value before and after, `user.set_password` only says the password changed, and `session.open` says whether the session is limited to the code screen (`after.emailConfirmationRequired`).
- `audit(action, target, detail)` keeps your own change: `before` and `after`, each at most 32 fields named like identifiers, every value a string of at most 200 characters, a number, a boolean, `null` or a list of at most 100 short strings, the whole at most 8 KB. A field whose name says secret (`password`, `token`, `code`, `hash`, `key`, `secret`, `cookie`, `credential`, `salt`, `otp`, `pin`…) refuses the whole call with `invalid`, and nothing is written. Never put a credential under another name: every superadmin reads the log, and backups copy it.
- `auditLog({ limit, operationId, target })` narrows the lines to one gesture or one target (`user:<id>`, as written); a number is still the limit. Each line carries `operationId`, `before` and `after` when it kept them.
- **Taking a gesture up again.** If your own write fails after `provision` created the account, call `provision` again with the same operation id and the same e-mail: while nobody ever signed in to that account, Timon finishes the creation instead of refusing a duplicate. The name, password and status you give now replace the first ones, the account's sessions close, the line is `user.create.resume`, and the result says `resumed: true`. Any other existing e-mail is still a `duplicate`.
- A Timon older than API 31 ignores the operation and the detail, and refuses an object given to `auditLog` (`invalid`): declare `apiVersion: 31`.

### Invitation links (API 31)

An invitation token is a credential: whoever holds it can choose the account's password. Keep it out of every address, where histories, proxies, access logs and a `Referer` header would keep it:

- Build the link with the token after `#`: `https://<install>/invite#token=<token>`. A browser never sends what follows `#` to a server. Timon's invitation page reads it, then takes it out of the address bar at once. It still reads `?token=` from links sent before, and takes it out the same way.
- Open `POST /invite/lookup` among your `routes.publicPaths`, which receives `{ token }` in its body and answers `{ email, name }`, or `404` when the invitation is unknown or spent. `GET /api/auth/account-provider` then says `inviteLookup: 'body'`, and the page posts the token instead of calling `GET /invite/<token>`. Without that route it says `'path'` and the page keeps calling `GET /invite/<token>`: keep that route for as long as a Timon older than API 31 may call your plugin.
- `POST /invite/accept` keeps receiving `{ token, name, password }` in its body.
- Timon logs a failed route under its parameter names (`/api/plugins/<id>/invite/:token`), never their values. Log no token yourself, nor the address of a request that carries one.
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

### Explaining an account's effective rights (API 31)

A role editor shows what an account may really do once its roles and groups are added up: `*` covers everything, `plugins:*` every right of that domain, `missions:read:all` also covers `missions:read` (but not the reverse), and a deny such as `-users:manage` wins over every grant, on the scopes of that action too. Rather than copying these rules, ask Timon's own evaluator:

```js
const held = rightsOf(userId);   // the list your source answers for this account
const why = ctx.permissionSource.explain(held, 'users:manage:all');
// { request: 'users:manage:all', allowed: false, grantedBy: ['*'], deniedBy: ['-users:manage'], ignored: [] }

const rows = ctx.permissionSource.explainAll(held, catalogue.actions.map((a) => a.permission));
```

- `allowed` is what Timon answers for an account holding exactly that list. A superadmin holds every right without going through it: say so yourself.
- `grantedBy` lists the grants that cover the request, `deniedBy` the denies that block it (with their `-`), each once and in your order: show them as the reason. `ignored` lists entries Timon skips because they are not rights, a typo in a role for instance.
- It reads only the list you pass: no account, no database. It needs the same permission as the source, `accounts:permissions-source`, and a signed plugin, but no registered source.
- At most 5000 grants of up to 200 characters, and 1000 requests for `explainAll`. A request that is not a right (empty, with spaces, a deny `-x`) or any other input is refused with an `invalid` error.
- A Timon older than API 31 has neither: declare `apiVersion: 31`, or check `typeof ctx.permissionSource.explain === 'function'`.

To share each project with part of the team only, the same plugin names the members of each project: see [Project sharing](project-sharing.md).

## Acting for a linked account

A plugin that serves other machines sometimes has to act on this machine for one of its accounts while that person is not signed in here: answer a question their agent asks, stop or talk to one of their missions, start one, open a task. It declares the sensitive permission `accounts:act-for` (`apiVersion: 33`, signed plugins only). It never grants itself that power: it **requests** a link, Timon shows the request to the account's holder, and the link acts only once that person accepts it.

```js
// 1. In a route the person calls from their browser, on your plugin's page:
const link = await ctx.accountLinks.request({
  userId,                                          // the local account
  subject: `peer:${peerKey} remote:${remoteId}`,   // what the link stands for in your plugin
  actions: ['questions.resolve', 'missions.kill', 'kanban.add'],
  days: 30,                                        // 1 to 90, counted from the acceptance
  reason: 'Lets your laptop answer and stop the missions it started here.',
  remote: { machine: 'Laptop of Alice' },          // the work comes from another machine
});
// link.status === 'pending': it acts on nothing yet.

// 2. Hear the answer instead of polling:
ctx.events.on('account_link_accepted', ({ linkId, userId, subject }) => { /* tell your peer it can act */ });
ctx.events.on('account_link_revoked', ({ linkId, reasonCode }) => { /* forget it */ });

// 3. Later, from your public route, a job or an event handler:
const acts = ctx.accountLinks.actFor(link.id);
await acts.questions.resolve(questionId, { answers: { 'Ship it?': 'Yes' } });
await acts.missions.kill(missionId);
await acts.kanban.add(
  { title: 'Fix the login page', agent: 'webapp.coder', project: 'webapp' },
  { idempotencyKey: `task:${peerRequestId}` },
);
```

### What the account's holder sees

- **The request.** Timon, not your plugin, shows it to the holder: your plugin's name and publisher, the `subject`, each action in Timon's own words, the lifetime, the ceilings, the other machine when the link is `remote`, and your `reason` as a quote. They accept or decline it in Timon, signed in from a browser on this machine. Nobody accepts for someone else, an administrator included, and a paired device cannot accept. A request nobody answers lapses after 24 hours.
- **Their links.** Each account sees the links that act for it in its own settings, with their status and end date, and revokes any of them there at once. An administrator sees every link of a plugin on that plugin's sheet, and can revoke them too.
- **Removing your plugin** revokes all its links; reinstalling it starts with none. Disabling it, or a licence that no longer covers it, suspends them: they act again when the plugin does, until they expire.

### Requesting a link

- **Who may request.** `request` works only in a request a person made from a browser session of this machine: for their own account, or by an administrator for another account, whose holder still has to accept. A job, a public route, a paired device, a mission's token and the daemon token are refused with `forbidden`. The account must be active and allowed to use your plugin (`account_inactive` otherwise).
- **What a link carries.** One account, one `subject` of yours (1 to 200 printable characters on one line, never a secret), at least one action, each once, a lifetime of 1 to 90 days, an optional `reason` (1 to 300 printable characters), an optional `remote` origin and optional `limits`. With `messages.send` (API 35), and only then, it also carries `agents`: the exact names of the 1 to 20 agents it may write to, each one the account can see. The holder is shown these names. Such a link cannot be `remote`. Any other field is `invalid`.
- **Waiting requests.** At most 20 requests of your plugin, and 3 for one account, wait at once; past that, `quota_exceeded`. A new request for the same account and subject replaces the one still waiting. Accepting a request for a subject that already has an active link replaces that link with a new id: the previous one answers `link_revoked`.
- **Reading them back.** `list()` returns your links, newest first (at most 500), `get(linkId)` one of them. Each carries its `status` and, when it is `revoked` or `suspended`, a `reasonCode`:

| `status` | Meaning | `reasonCode` |
| --- | --- | --- |
| `pending` | Requested, not answered. Acts on nothing. | — |
| `active` | Accepted, acting. | — |
| `suspended` | Accepted, but cannot act now. Acts again when the cause goes, until it expires. | `plugin_inactive`, `account_inactive` (the account is disabled or suspended by the licence), `plugin_access_withdrawn` (the account may no longer use your plugin) |
| `expired` | Past its end, or a request that lapsed. Final. | — |
| `revoked` | Ended. Final. | `declined`, `holder`, `superadmin`, `plugin`, `replaced`, `plugin_removed` |

- **Ending one.** `revoke(linkId)` ends a pending or active link of yours and returns `true`, `false` when there was nothing to end.
- **Events.** With `events:subscribe` as well, `ctx.events.on` hears `account_link_accepted`, `account_link_declined`, `account_link_revoked`, `account_link_suspended` and `account_link_resumed`, each with `{ linkId, userId, subject, reasonCode }`. Only the plugin that holds the link hears of it.

### Acting through a link

- **The actions.** `questions.resolve`, `missions.send`, `missions.kill`, `missions.spawn`, `kanban.add`, and nothing else: no read, no edit, no deletion, no administration. Each also needs the manifest permission its own facade needs (`questions:answer`, `missions:control`, `missions:spawn`, `kanban:write`), and `missions.spawn` and `kanban.add` need the account's own `missions:spawn` and `kanban:write` rights. Every call checks the link, the account and these permissions again: a revocation takes effect at the next call.
- **Leaving messages for agents (API 35).** `messages.send` has no method on `actFor`. It lets a [read-only mission](missions-control.md#let-it-write-to-an-agent-api-35) of your plugin leave messages that belong to the account, for the link's `agents` and no other: name the link in `readOnly: { agentMessages: { to, max, accountLink: link.id } }`. It needs the manifest permission `messages:send`, and an account allowed to send and read agent messages. The mission stays your plugin's and gains no other right.
- **Only the account's own rows.** A mission, question or task of another account answers `not_found`, like one that does not exist, even when the linked account is an administrator.
- **Nothing chosen by the caller.** A mission or a task opened through a link belongs to the account and runs with its agent's own configuration, on the account's own subscription: a link never borrows anyone else's (`account_right_missing`). An extra field (`model`, `backend`, `permissionMode`, `allow`, `extraMcp`, `extraSkills`, `pipeline`, `mirror`, `owner`…) is refused with `invalid`. `readOnly` only narrows. A task still goes through the project's review chain.
- **Remote work.** When the link carries `remote`, every mission and task it starts is work another machine causes, whatever the caller passes: where this machine cannot fence it strictly, the action fails with `remote_execution_refused` and nothing runs ([A mission another computer causes](missions-control.md#a-mission-another-computer-causes)).
- **Ceilings.** Per sliding hour, a link starts at most 20 missions and tasks together and sends at most 60 messages (`missions.send` and `messages.send` together), and at most 3 missions it started run at once. A request may lower these in `limits`, never raise them (`invalid`). Missions and tasks also take your plugin's spawn approval (`forbidden` while the operator has not approved it) and its quota, and the account's own limits apply. Past any ceiling: `quota_exceeded`, and nothing happened.
- **Idempotency keys.** `missions.spawn`, `missions.send` and `kanban.add` take a required `{ idempotencyKey }`: 8 to 128 printable characters, one per call you mean to make once, for instance the id of your peer's request. Within 24 hours, a call that reuses a key on the same link has no effect and fails with `duplicate`. When the input was the same (a replay), the error carries what the first call returned in `result`; when it differed, it carries none. `missions.kill` and `questions.resolve` take no key. Protecting the transport between your machines against replay (a nonce, a timestamp) stays your plugin's work.
- **The caller lends nothing.** `actFor` acts with the account's rights whoever calls: your public route (where you authenticated your peer yourself), a job, an event handler. A request carried by a mission's token or by the daemon token, or one made by another person, is refused with `forbidden`. It is no session: `ctx.user()` and `ctx.caller()` keep answering for the real caller, and no cookie or token is issued.
- **While your plugin is inactive.** Missions started through its links stop, and its tasks are held, like your plugin's own work; they resume when it is active again.
- **Traces.** Every request, answer, revocation and action, refused ones included, lands in the audit log under the account, with `plugin:<id>` as actor; writes carry `origin: { kind: 'plugin', id }` on their events.
- **Errors.** A refusal of the link throws a `PluginAccountLinkError`. The class lives in Timon, so tell it by `name`, then read its `code`: `invalid`, `forbidden`, `link_not_found` (also for a link of another plugin), `link_pending`, `link_expired`, `link_revoked`, `link_suspended` (your plugin is inactive), `account_inactive`, `action_not_granted`, `account_right_missing`, `quota_exceeded`, `duplicate`. A refusal of the action itself is the matching facade's (`PluginQuestionError`, `PluginMissionError`, `PluginTaskError`).

```js
try {
  return await acts.missions.spawn({ agent: 'webapp.coder', mission }, { idempotencyKey: peerRequestId });
} catch (err) {
  if (err.name === 'PluginAccountLinkError' && err.code === 'duplicate' && 'result' in err) return err.result;
  throw err;
}
```

## Plugins and modules

```js
const installed = await ctx.plugins.list();   // a request sees what its account may see; a job sees everything
const modules = await ctx.modules.list();
await ctx.plugins.setEnabled('@timon/telegram', false);
```

`setEnabled` needs the `plugins:manage` right on the account for a bundled module, and a superadmin for a third-party plugin. It is refused in a job and on your own plugin. Mind what that means: a plugin holding `plugins:manage`, in a request made by a superadmin, can switch off another third-party plugin, a monitoring plugin for instance. That is why `plugins:manage` is sensitive and why the operator reads it at install. Core modules cannot be switched off. Installing and removing plugins stays with the operator.

## System, backup, browser, docs, license

- `ctx.system.health()` — liveness, live missions, resource and memory figures. `doctor()` — the machine report (binaries, capabilities); a superadmin's request, or a job. From API 20 it also carries `terminal` (`available`, `reason`): whether the built-in terminal can start on this machine, and the loader's error when it cannot; an older daemon's report has no such field. From API 32, `doctor().missionIsolation.remoteExecution`, and `remoteExecution()` on its own (a job or a signed-in request, never an anonymous one), say whether this machine runs a mission another computer causes: `state` is `qualified`, `refused` with a `reason`, or `unisolated` ([A mission another computer causes](missions-control.md#a-mission-another-computer-causes)). `logs({ kind: 'daemon' | 'desktop', lines })` — the last lines, newest first, vault values masked, never the prompts log; a superadmin's request only, never a job.
- `ctx.backup.status()` and `enable()` (idempotent; there is no `disable`). Both are a superadmin's request, or a job: the status names where the archives of every account lie.
- `ctx.browser.list / status / start / stop(project)` — **deprecated.** It drove the per-project container browsers, which were removed: `list` returns an empty list, `status` and `stop` return `undefined`, and `start` is refused with `unavailable`. It stays so a plugin built against it keeps loading.
- `ctx.docs.search(query)` and `ctx.docs.read(route, heading?)` — this version's documentation, offline.
- `ctx.license.edition()` — `'lite'` or `'expert'`, and nothing else. Activating, installing or removing a licence is not available to plugins. The edition does not tell a paid licence from Free: never use it to unlock a paid feature.
- `ctx.license.entitled(feature)` — from API 32, `true` when a paid licence is in force and includes this exact feature, `false` otherwise: no licence, Free, a licence that expired or was revoked, or one without the feature. The feature must be listed in the manifest's [`license.features`](#licence-features); any other name is refused with `invalid`. The answer is read at each call: ask again rather than keep it.

## Licence features

A plugin sold with a paid offer lists the licence features it needs in its manifest (`apiVersion: 32`):

```json
{
  "timon": {
    "apiVersion": 32,
    "permissions": ["license:read"],
    "license": { "features": ["your-feature"] }
  }
}
```

Each name is exact: lowercase letters, digits, `.`, `_` or `-`, at most 64 characters, no wildcard, at most 16 names. The plugin loads only while the licence in force includes every feature it lists. Without them it stays installed and is listed as `skipped:unlicensed`, with the missing features named; it loads on its own once a licence that includes them is activated, and stops when that licence ends, without a restart. A daemon older than API 32 refuses the manifest on its `apiVersion` instead of loading the plugin without the check.

Inside the plugin, call `ctx.license.entitled(feature)` before a paid action rather than at start-up only: the licence can change while the plugin runs. Which offer includes which feature is decided by the offer, not by the plugin.
