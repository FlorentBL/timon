# Secrets vault: short specification

What the vault guarantees and where the code lives. Source comments cite
sections of the long internal specification as `SECRETS-VAULT.md §n`; this
file is the part that matters when you change the code. It holds no key, no
value and no deployment detail. The user page is
`public-docs/docs/usage/secrets.md`.

Threat model: an agent that misreports its own identity, a token printed by a
careless command, a plugin that asks for more than it was given. The vault does
not defend against an agent that is hostile and already entitled to a value.

## Model

A secret is a **name** (an environment-variable identifier,
`^[A-Z][A-Z0-9_]*$`) and one or more **values**. Each value is a row of
`secrets`: an id, the sealed value, a `mode`, an optional broker specification,
a note and two lists.

- **Mode.** `inject`: the value enters an environment. `broker`: it never
  leaves the daemon, which acts on the agent's behalf.
- **Recipients** (`secret_grants`): `everyone`, `project:<slug>`,
  `agent:<name>`, `plugin:<id>`. They add up. No recipient means the daemon
  alone. Each grant carries the date it was opened.
- **Conditions** (`secret_restrictions`, `(kind, ref)` pairs): `backend` and
  `expires_at`. They narrow; they never add a recipient. Removing a recipient
  therefore cannot widen a value, and lifting a condition is its own act.
- **Spellings.** One function understands the old ones (`canonicalScope`):
  `global` is `everyone`, `agent:plugin:<id>` is `plugin:<id>`, and a
  `backend:<id>` grant is a backend condition. Data written under the old
  model is converted at startup.

Two values of the same name may not share a recipient.

## Sealing

Every value is sealed with an authenticated cipher. The envelope is bound to the
row's identity (its id and name), so a value copied into another row does not
open. The master key lives in the OS keyring when the host has one, otherwise in
a file of the Timon home that no export carries. A key that cannot be read is
**never regenerated**: a new one is created only when no key exists anywhere and
no sealed row exists. Anything else fails without writing.

## Resolution

`secrets/resolve.ts` is pure: no I/O, no decryption. The same functions answer
the environment of a mission, the broker, a plugin and the "who receives what"
view (`secrets/effective.ts`), so no screen can say what the delivery would not
do.

For a target (agent, project, optionally a backend) a value is a candidate when:

1. it is not expired;
2. if it is reserved to backends, the target names one of them. Only the
   resolution of a backend profile's own credentials names a backend; the
   vault slice of a mission, a plugin and the broker never do, so a reserved
   value never answers them;
3. a recipient matches: `everyone` matches every mission agent and never a
   plugin; `project` matches the target's project; `agent` matches the agent
   name; `plugin` matches the plugin's address only. A recipient with an empty
   reference matches nothing.

A reserved value with no recipient is open to the backend's own process, for
every mission it runs. A value with no recipient and no reservation answers
nobody. A reserved value is therefore never in the environment the agents
receive (it answers no mission slice, no plugin, no broker call): the
sentences of the interface say "reserved for the credentials of the
backend", never "for the agents on the backend".

**Broker and backend do not mix.** `resolveBrokerSecret` names no backend, so
a `broker` value with a backend condition is a value nothing can use. The
store refuses to write the pair (`assertBrokerBackendCompatible`): create,
update, `addSecretCondition` and the legacy `backend:<id>` grant answer
`broker-backend-condition`, which the routes map to
`secret_broker_backend_condition` (400). `inject` with a backend condition
stays allowed. A row already in that state is left as it is, can still be
edited for something else, and is reported: `PublicSecret.unusable` and
`unusable_reason: 'broker_with_backend_condition'` on the listing, the same on a
`not_received` entry of `/api/secrets/effective`. The Secrets page puts it
under "To handle".

Name collisions: the most specific recipient wins (agent and plugin, then
project, then a backend reservation, then `everyone`); then the value reserved
to the target's backend; then the most recent write; then the id, so the
outcome is deterministic. `inject` and `broker` are resolved by two separate
functions on purpose: one fills an environment, the other authorises the
daemon to act, and a single call must never be able to do both.

## Expiry

`expires_at` is a millisecond epoch; the daemon stores an instant and the
clients convert. A date without a time (`--expires 2026-12-31`, the date field
of the page) means the end of that day, 23:59:59.999 in the local time of the
machine running the command or the browser; a date-time keeps its exact
instant. From that instant nobody receives the
value: no environment, no broker call, no plugin. The earliest date wins if
there are several; an unreadable date counts as already passed, since a
condition that cannot be understood must close a value, not open it. Callers
journal the refused attempts (`expiredFor`).

## Mission environment

A mission starts from a whitelist of system variables (exact names and a few
families) plus the values it is entitled to. It does not inherit the daemon's
environment. A module that is off never widens the whitelist. The environment
is built once, at launch: a value opened later reaches the mission through the
message sent when it is opened and through `timon secret exec`, which resolves
the rights at the call, refuses all names if one is refused, and journals each
name as `exec`.

## Broker

A `broker` value is used through `timon_http_call` (and a git credential
helper). Its specification is validated at the write, never at call time:

- `http`: a **mandatory, non-empty** list of host names (exact name or a
  subdomain, never a substring), one header and a template containing
  `{{value}}`. Only `inject.kind = "header"` exists: a value in a query string
  would end in access logs, so the interface offers no query-parameter template;
- `git`: the host list and an optional user name.

Redirects are not followed, the credential header cannot be overridden by the
caller, and the value is composed into the outgoing request in one place only.
The broker protects the value, not its use: the journal is the control.

## Journal

`secret_access` records `inject`, `broker`, `reveal`, `create`, `request`,
`erase`, `fill` and `exec`, each as `ok` or `denied` with a short reason, the
mission and the agent. It never holds a value. The "last used" date is the
latest successful `inject` or `broker`. A per-mission read serves the Secrets
card of a conversation.

## Requests and creation by a mission

A mission has no right to manage the vault. It asks for a value with
`secret_request` (lifetimes `once`, `mission`, `persistent`; the answer goes to
the vault and never into the conversation) or stores one with `secret_create`.
A created or kept secret has no recipient, so an opening card appears in the
conversation. Opening is a signed-in superadmin's act; the recipient comes from
the mission row, never from the request body. `secret_list` and
`GET /api/secrets/effective` answer a mission for itself only (identity from its
token, not from a parameter) and name the non-delivered secrets of its own
project only.

## Rotation

`rekeyVault`: stage the new key beside the old one, reseal every envelope in one
transaction, promote the new key with an atomic rename. `recoverVaultRotation`
finishes the job after a stop between the last two steps by testing which key
opens a sealed row. Which rows are resealed comes from the holders registry.

## Holders registry

`secrets/holders.ts` declares once every place where Timon keeps a sealed value:
the vault, MCP variables, plugin settings, connections and own secrets, browser
passwords, machine tokens, trigger secrets, MCP sign-ins in progress, and the
keychain-held browser passwords (listed, not rotated). The same list drives the
rotation and the inventory (`GET /api/secrets/holders`: labels and counts, never
a value), so a store cannot be rotated without being shown, or shown without
being rotated. Stores are not merged: identity is bound to the sealing, and each
owner keeps its own lifecycle.

## daemonSecret

`daemonSecret(name)` is how the daemon reads its own credentials (push keys, the
Telegram bot token, the remote-access key). Order: the process environment, then
a vault value of that name with **no recipient** (what the import of
`secrets.env` creates), then the file, with a warning that names the credential
and never the value. The file is deleted from the Secrets page once the vault
holds every key of it; only a signed-in superadmin may do it.

## Routes and rights

Every route declares its authentication. Reading and managing the vault need
`secrets:manage`; opening a value, setting a condition, revealing and rotating
need a superadmin; a reveal also needs a browser session and the account
password. A mission is refused with a sentence that says what to use instead. The
mission-facing routes (broker, `exec`, `effective`, requests) sit before the
router-wide guard and identify the caller from the mission token.
