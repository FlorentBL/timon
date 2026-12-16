---
title: Per-user connections
sidebar_position: 14.6
---

A plugin that talks to a service **each user runs or owns** — their own gateway, instance or account — declares a **connection type**. Every user then adds their own connection in **Settings → Secrets → Connections**: an address, the fields your type asks for, and keys that go to the vault. Nothing is written in `timon.config.json`.

Requires `apiVersion: 7`.

## Declare a type

```json
"timon": {
  "id": "acme-gateway",
  "apiVersion": 7,
  "permissions": ["connections:register", "connections:users:read", "http:outbound"]
}
```

```js
export function apply(ctx) {
  ctx.connections.registerType({
    name: 'gateway', version: 1,
    label: 'Acme gateway',
    configSchema: z.object({ workspace: z.string().optional() }).strict(),
    fields: [{ key: 'workspace', label: 'Workspace' }],
    secrets: [{ name: 'apiKey', label: 'API key', required: true }],
    // Optional: what the "Test" button does. `fetch` stays on this connection's address.
    async test({ connection, secret, fetch }) {
      const response = await fetch(new URL('health', connection.url), {
        headers: { authorization: `Bearer ${await secret('apiKey')}` },
      });
      return { ok: response.ok };
    },
  });
}
```

The type id is qualified: `acme-gateway:gateway@1`. It disappears when the plugin unloads; the connections users created stay.

## Finish pairing inside your plugin

With **API 33**, signed and built-in plugins can save a connection during pairing, as can unsigned plugins loaded in [developer mode](testing.md#developer-admission). Declare `connections:register` and the sensitive permission `connections:users:write`. Keep `connections:users:read` if you also need to read keys, and `http:outbound` for `ctx.fetch`.

Call the methods from a request made through a **superadmin's browser session on this machine**. Only that account's connections and types currently registered by your plugin are eligible. Jobs, anonymous requests, paired devices, mission tokens and the daemon token cannot write. Finish the call before sending the response.

For the gateway above, once the person has chosen the destination and your plugin has verified the peer, save the connection in the host half.

```js
const connection = await ctx.connections.createOwn('acme-gateway:gateway@1', {
  label: 'Office gateway',
  url: 'https://gateway.example.org/',
  config: { workspace: 'office' },
  secrets: { apiKey: peerKey },
});
```

The connection is approved and enabled immediately. Settings refreshes automatically. Both `createOwn` and `updateOwn` return a [PluginUserConnection](api-reference/type-aliases/PluginUserConnection.md) with secret names only. Put credentials only in `secrets`. The same address, configuration and vault rules apply as in the form. Ask before setting `allowPrivateNetwork: true`.

- To rotate a key, call `await ctx.connections.updateOwn(connection.id, { secrets: { apiKey: nextKey } })`. Omit a key to keep it or pass `null` to remove an optional one. A supplied `config` replaces the whole configuration. You can also change `label`, `url`, `allowPrivateNetwork` and `enabled`.
- To disconnect and delete the keys, call `await ctx.connections.removeOwn(connection.id)`.
- To let the person use the form instead, link to `/settings/connections?type=acme-gateway%3Agateway%401&new=1`. Use `encodeURIComponent` for the qualified type. The link opens the form without submitting it.

### When the other machine calls back

An invitation authenticates a peer to your plugin. It cannot approve a connection in Timon. On the inviting machine, record the issuer's account ID when issuing the invitation. After validating the callback, keep the pending key in [plugin secret storage](secrets.md#your-plugins-own-secrets) and bind the pending operation to that invitation.

On the issuer's next refresh, have the browser send a POST to finish pairing. Pass the original issuer's ID as `ownerUserId` in the second argument of `createOwn`. This optional check rejects a different signed-in account. The session always determines ownership. Consume the pending operation once, keep the resulting connection ID for retries, and clear the temporary key on success or expiry.

## Use the connection of one account

```js
const [connection] = await ctx.connections.forUser(ownerUserId);
const key = await ctx.connections.userSecret(ownerUserId, connection.id, 'apiKey');
const response = await ctx.fetch(new URL('v1/runs', connection.url), {
  headers: { authorization: `Bearer ${key}` },
});
```

- `forUser` returns the connections of that account for your plugin, with the **names** of their secrets, never the values. Inside a request, it only accepts the signed-in caller.
- `userSecret` returns a key only for a connection that is **approved** and **enabled**.
- `ctx.fetch` reaches the address of an approved connection even when it is not in the operator's `pluginPolicy.http.allow`.

## Approval and network rules

A connection saved by a superadmin is approved on creation. Other accounts wait for an administrator to approve it in the same Settings pane, unless the operator allows self-approval with `pluginPolicy.http.connectionApproval: "owner"`. Changing the origin or the *local network* flag applies the approval policy again.

Timon checks the address before each request and each redirect:

- link-local and cloud metadata addresses, multicast and `0.0.0.0` are never reachable;
- loopback, private network and Tailscale addresses only when the user ticked *This service is on my machine or local network*;
- HTTPS is required, except towards loopback and Tailscale addresses.

A refused address rejects with an error that names the rule, never a key. A connection address has no query string or fragment: keys go in the secrets. Only a signed-in person adds, changes, approves or removes a connection; an agent's token cannot.

## When your plugin is removed

`timon plugin remove` keeps the connections but sends them back to approval and deletes their keys. After a reinstall, `forUser` returns them with `approval: "pending"` and no secret names, `ctx.fetch` refuses their addresses, and `userSecret` returns `undefined` until an administrator approves them again and each owner re-enters the key. Handle a connection with no key: say so to the user rather than sending an empty credential. A plugin updated in place keeps its connections. The same happens without that command when a different package takes your plugin's id, before the new package runs: a different npm name, or an unsigned copy of a signed package. The signed release of a package installed unsigned keeps its connections, like any update.

## Your own form

Without anything else, Settings builds a form from `fields` and `secrets`. To replace it, your browser half registers in the keyed slot `settings.connection.form`, under the type id, and reads `useConnectionForm()` from `@timon/ui`:

```js
import { useConnectionForm } from '@timon/ui'

function GatewayForm() {
  const form = useConnectionForm() // { type, mode, initial, approvalRequired, submit(input), cancel() }
  const initial = form?.mode === 'edit' ? form.initial : null
  // … your fields, prefilled from `initial` when editing, then:
  // await form.submit({ label, url, secrets: apiKey ? { apiKey } : {} })
}

export function apply(ctx) {
  return ctx.slots.register({ slot: 'settings.connection.form', key: `${ctx.id}:gateway@1` }, GatewayForm)
}
```

Declare `settings.connection.form` in `client.slots`. Only the plugin that declared the type is shown there.

The same form adds and edits a connection:

- `mode` is `create` or `edit`. A form that ignores it keeps working as a create form, and an older Timon does not set it: read a missing `mode` as `create`.
- `initial` is the connection being edited, `null` when creating. It carries the names of its secrets (`initial.secrets`), never their values: leave the secret fields empty and tell the user that empty keeps the current key.
- On an edit, `submit` sends only what differs from `initial`; a secret left empty or absent keeps the stored one.
- `approvalRequired` says whether saving waits for an administrator. When it is true, warn before saving that a new address or a change of *local network* asks for approval again.
