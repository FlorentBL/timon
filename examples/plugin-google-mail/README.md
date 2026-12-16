# Unread Gmail threads (template)

A starting point for a plugin that reads the Google accounts connected to
Timon through `ctx.google` (API 22). Read `lib/index.js` (about 90 lines), copy
the folder, change the manifest `id` and the `google.scopes`, then adapt the
routes. The contract is `PluginGoogle` in the SDK reference.

The plugin holds no token: Timon calls Google's MCP server for it, with the
account's own access, and only for the accounts a person granted to it.

- `POST /api/plugins/google-mail-example/connect` with `{ "email": "…" }`
  (optional) asks for every scope of the manifest. It answers `url`, a page of
  Timon that names the plugin, the account and the scopes; nothing is granted
  before the person clicks **Allow** there. `url` is `null` when nothing is
  missing.
- `GET /api/plugins/google-mail-example/accounts` lists the accounts granted
  to the plugin, with the scopes it may use on each.
- `GET /api/plugins/google-mail-example/unread?account=<id>` lists the unread
  threads of an account, marked as outside text, ready for an agent's brief.
  A missing scope answers `409 scope_missing` with `consent_url`.

What it reads is Google content: the template keeps it until its `expires_at`,
and drops it at once when the account is withdrawn (`google.account.changed`,
`removed`) or when retention is due. Keep it that way when you adapt it.

`google:use` is sensitive and named apart on the install sheet.
