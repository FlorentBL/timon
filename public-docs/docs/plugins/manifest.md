---
title: Manifest
sidebar_position: 3
---

The `timon` field in `package.json` declares the plugin contract. The npm package uses `type: "module"`; `main` points to host code, when present, and `exports["./client"]` points to the browser entry.

| Field | Contract |
| --- | --- |
| `id` | Required; 3–40 lowercase letters, digits or hyphens in the current third-party validator; `hooks` is reserved |
| `apiVersion` | Required positive integer; minimum supported API contract |
| `kind` | One kind or a nonempty list; inferred from slots when absent |
| `label`, `description`, `author` | Optional nonempty display strings |
| `cover` | Optional package-relative image path, not a remote URL: the banner at the head of the plugin's page, 1600 × 400 recommended ([The page's banner](#the-pages-banner)) |
| `icon` | Optional package-relative SVG: the picto of the Marketplace card, painted as a mask in the theme's text colour (only its shape counts; a 24×24 line drawing reads best). Not a remote URL |
| `screenshots` | Additional package-relative images; default `[]` |
| `title`, `summary`, `categories`, `keywords`, `homepage`, `repository`, `support` | Optional presentation of the plugin's page and of the catalogue's cards. Need `apiVersion: 38` to be checked ([below](#presentation)) |
| `permissions` | Requested capabilities; default `[]` |
| `client.slots` | Admitted UI surfaces; default `[]` |
| `client.external` | External module declarations; default `[]` |
| `client.mode` | `esm` by default; schema also accepts `iframe` |
| `declares` | Slots opened for other components, mapped to `single`, `list` or `keyed` |
| `route` | Page route; required for a page, forbidden otherwise. A route of the product, or a path below one, is refused (see [Page](page.md)). Agents find it with their `ui_routes` tool, titled with your `label`, for the users who can open your plugin |
| `standalone` | The page offered as an app of the person's system, in a window of its own: `enabled`, `route` (relative to `route`), `defaultName`, `icon`, `minSize`, `permissions`. For `kind: page` only; needs `apiVersion: 30`. Unlike the rest of the manifest, an unknown key in it is refused ([Standalone apps](page.md#standalone-apps)) |
| `modifies` | Informational list of affected surfaces; default `[]` |
| `contains` | Child manifest IDs for bundles only |
| `team.manifest` | Package-relative path of the `timon-agent-import` document of a [team pack](team.md); required for `kind: team`, refused otherwise. Needs `apiVersion: 21` |
| `settings` | Declarative fields: `key`, `type`, `label`, optional `default`. On the **Settings** tab of the plugin's page, each field is one row: the first sentence of its `label` is the title, the rest shows below it as secondary text, then the value and one action to change it, so keep the first sentence short |
| `webhooks` | Incoming webhooks: `name` (lowercase slug) and `auth`, the sender's signature format — `standard` (default), `github`, `gitea`, `forgejo`, `gitlab`, `stripe`, `slack`, `shopify`, `linear`, `discord` or `meta`. Any value other than `standard` needs `apiVersion: 8`. Needs `webhooks:receive` ([Receiving webhooks](webhooks.md)) |
| `listens` | Business events of other plugins this plugin listens to with `ctx.businessEvents.on`, each by full name `<plugin id>:<name>@<version>`. At most 50, no duplicates. Needs `events:listen` and `apiVersion: 22` ([Listening to another plugin's events](integrations.md#listening-to-another-plugins-events)) |
| `migrations` | Package-relative folder of the migrations of the plugin's own database: `001-name.sql`, `002-name.sql`… Needs `storage:sql` and `apiVersion: 15` ([below](#database-and-migrations)) |
| `routes.publicPaths` | Routes of the plugin that anyone may call without a session: `{ method, path }`, `GET` or `POST`, at most 10. Needs `http:public` and `apiVersion: 15` ([below](#routes-reachable-without-a-session)) |
| `license.required` | Whether the licence must explicitly permit the plugin; default `false` |
| `license.features` | Licence features the plugin needs, exact names (lowercase letters, digits, `.`, `_`, `-`; no wildcard; at most 16). The plugin loads only while the licence in force includes all of them, and `ctx.license.entitled` answers for these names only. Needs `apiVersion: 32` ([Licence features](administration.md#licence-features)) |

Slot names have lowercase alphanumeric dot-separated segments beginning with a letter. Routes start with `/`, use lowercase alphanumeric or hyphenated segments and contain no query or traversal. Covers and screenshots are confined to the package and accept PNG, WebP, JPG, JPEG or SVG paths.

Unknown manifest keys are ignored. Known fields with invalid values, incompatible kinds/slots or an API version newer than the daemon are refused. Use the real templates' **ESM** mode for browser plugins; an accepted schema option alone does not demonstrate an alternate runtime integration.

## Presentation

Besides `label`, `description`, `author`, `cover`, `icon` and `screenshots`, a manifest can describe the plugin for its page and for the marketplace's cards and search (API 38). Every field is optional; the price of a plugin is never part of its manifest.

| Field | Contract |
| --- | --- |
| `title` | Long title of the plugin's page, one line of at most 100 characters. `label` stays the short name of cards |
| `summary` | One sentence for cards and search results, at most 200 characters |
| `categories` | One to three lowercase slugs, from the [categories Timon knows](#categories) |
| `keywords` | One to ten search words, at most 32 characters each, no duplicates |
| `homepage` | The plugin's website, an `https://` address |
| `repository` | The plugin's source repository, an `https://` address. Not npm's `{ "type", "url" }` object, which stays at the root of `package.json` |
| `support` | Where a user asks for help: an `https://` address or an e-mail address |
| `palette` | Two to four colours of the [page's banner](#the-pages-banner), each `#rrggbb`. Unlike the other fields, an invalid list is ignored rather than refused |

```json
"timon": {
  "id": "acme-crm-sync",
  "apiVersion": 38,
  "label": "Acme CRM",
  "title": "Acme CRM sync: your contacts in every agent",
  "summary": "Keeps the Acme CRM contacts your agents read up to date.",
  "categories": ["communication"],
  "keywords": ["crm", "contacts"],
  "homepage": "https://acme.example/timon",
  "repository": "https://github.com/acme/timon-crm-sync",
  "support": "help@acme.example",
  "palette": ["#1b3a8c", "#6d5dfc"]
}
```

From `apiVersion: 38`, an invalid presentation field refuses the manifest, naming the field. A manifest that declares less loads on older versions of Timon, which ignore these fields; on a Timon that implements contract 38 or later, an invalid one is dropped rather than refused, and a valid one is read. `PluginPresentation` in `@timon-ai/sdk` lists every presentation field.

### Categories

Timon files plugins under `ai`, `communication`, `development`, `publishing`, `agents`, `voice`, `monitoring` and `appearance`. Any other slug is accepted and filed under `other`. A plugin that names no category is filed from its kind: `provider` under `ai`, `theme` under `appearance`, `dictation` under `voice`, and everything else under `other`. Naming a category needs no newer `apiVersion`: an older Timon ignores it.

### The page's banner

The page of a plugin opens on a banner, with the plugin's tile resting on its lower edge. Timon takes the first of these that exists:

1. your `cover`, shown full width. It is not repeated among the screenshots. Make it 1600 × 400 (4:1) and keep what matters in the middle: the banner has a fixed height, so a narrow window crops the sides and a wide one the top and bottom. The image is never stretched. If it cannot be loaded, the banner falls back to the colours below;
2. a gradient of your `palette`, two to four `#rrggbb` colours, the first one as the ground;
3. the colours of your tile, as it is drawn:
   - the catalog's picture of your plugin: that picture's own colours, black and grey included;
   - a provider Timon knows: its brand's colours;
   - your `icon`, which the tile repaints in the hue of your category: that same hue, whatever colour the file is drawn in.

Declare a `palette` when the banner should use other colours than your tile.

### How the catalog shows your plugin

In Timon's catalog (**Marketplace → Discover**, see [Find and install plugins](../usage/find-and-install-plugins.md)):

- the **card** shows your `label`, a short description, your publisher name and a trust badge. The badge (Official, Verified, Community) is given by the catalog's review, never by the manifest;
- the **plugin's page** shows your package's `README.md`, the permissions your manifest asks for in plain words, its licence, its versions, and links to your `homepage`, `repository` and `support`;
- `keywords` and `categories` help people find it by search.

Timon renders the README on the user's computer and the user's browser loads nothing from elsewhere: it drops images, styles and scripts, and opens links in the browser. Write a README that reads well as text and links, and say in it what the plugin does with each permission it asks for. A version whose plugin API is newer than the user's Timon, or whose `engines.node` excludes the Node.js Timon runs plugins on, is not offered to them.

## Database and migrations

A plugin that declares `storage:sql` gets its own SQLite database as `ctx.sql`: a file of its own in its data folder, never Timon's database. Declare the folder of its migrations in the manifest:

```json
{
  "timon": {
    "apiVersion": 15,
    "permissions": ["storage:sql"],
    "migrations": "migrations"
  }
}
```

The folder holds `.sql` files named `NNN-name.sql` and numbered from 1, without gaps: `001-create-notes.sql`, `002-add-tags.sql`. When the plugin starts, before its `apply` runs, Timon applies every migration it has not applied yet, each in one transaction, and remembers the last one in the database. A migration that fails is rolled back and the plugin does not start: the plugin list shows it as `skipped:migration` with the error, and it never runs against a half-migrated schema. Installing an older version of the plugin than the one that migrated the database is refused for the same reason.

```js
export function apply(ctx) {
  const add = ctx.sql.prepare('INSERT INTO notes (body) VALUES (?)');
  ctx.router().post('/notes', (req, res) => res.json(add.run(req.body.text)));
  ctx.router().get('/notes', (_req, res) => res.json(ctx.sql.prepare('SELECT * FROM notes').all()));
}
```

- `ctx.sql.prepare(sql)` returns a statement with `get`, `all` and `run`. They are synchronous, and parameters bind by position or by name.
- `ctx.sql.transaction(fn)` runs `fn` in one transaction: everything or nothing.
- `ATTACH`, `DETACH` and `load_extension` are refused, and the database is limited to 256 MB.
- The data survives updates and restarts. When the plugin is uninstalled, its data folder goes to the trash with the rest of its data.
- Keep account ids as plain text columns: the database cannot reference Timon's own tables.

## Routes reachable without a session

Every route of a plugin needs a signed-in caller, except the ones it declares in `routes.publicPaths`, with the sensitive permission `http:public`. They are for the pages a person opens before having an account, such as accepting an invitation:

```json
{
  "timon": {
    "apiVersion": 15,
    "permissions": ["http:public"],
    "routes": { "publicPaths": [
      { "method": "GET", "path": "/invite/:token" },
      { "method": "POST", "path": "/accept" }
    ] }
  }
}
```

- A path is relative to the plugin's own prefix, `/api/plugins/<id>`. It is made of lowercase segments and `:name` parameters, each matching one segment, with no wildcard. Nothing outside the prefix can be opened.
- Only the declared method opens: a `POST` to a path declared `GET` still needs a session.
- Timon guards these paths before your handler runs. It allows 60 requests a minute per address and per plugin, then answers `429`. It refuses a body over 64 KB with `413`, and a cross-site `POST` with `403`.
- The paths open when the plugin starts and close when it is disabled or uninstalled.
- In the handler, `ctx.user()` is `undefined` for an anonymous caller: check whatever the request carries (a token, a code) yourself.

## Node version (`engines.node`)

The host half runs inside the Timon daemon, on the daemon's own Node. A packaged Timon brings its own runtime and does not use the Node installed on the machine, so upgrading the system Node changes nothing for a plugin. Settings › System › Installation shows the version in use.

If your host half needs a recent Node feature (`node:sqlite`, for example), declare it in the standard npm field, at the root of `package.json`, not in the `timon` manifest:

```json
{
  "engines": { "node": ">=22.5" }
}
```

Timon compares this range to the daemon's Node:

- at install (`timon plugin add`, or **Install** on the Marketplace page), a plugin the daemon's Node does not satisfy is refused, and the message names both versions;
- an update to such a release leaves the installed one in place: `timon plugin add <name>` reads the new release's `engines.node` from the registry first, and when it cannot, it puts the previous release back;
- a plugin brought by a bundle is named on the bundle's install sheet: it is installed with the bundle, but does not load, and nothing is asked for it;
- a plugin already installed that no longer fits is not loaded, and the Marketplace page shows the same reason;
- `timon plugin check` reports it as an error.

The CLI asks the running daemon for its Node version. When no daemon answers, it can only compare with its own Node: `timon plugin add` then prints a warning instead of refusing, and the daemon checks again when it loads the plugin.

Only plugins with a host half are checked: a widget, a page, a theme or a provider pack never runs on the daemon's Node. The usual npm forms are understood (`>=22.5`, `^20.11.0`, `~20.18`, `20.x`, `>=18 <23`, `^20 || >=22`, `18 - 20`). A range Timon cannot read does not block the install, and `timon plugin check` warns about it. Without `engines.node`, nothing is checked.

## Shared browser modules

Keep these imports external to a browser bundle:

```text
react
react-dom
@timon/ui
@timon/api
@timon/theme
@timon/navigate
```

For esbuild, use `format: 'esm'`, `bundle: true` and an `external` array containing those exact specifiers. Do not embed another React instance. Include the built browser file in the published package: installation does not run lifecycle scripts.

### React 19, shared with Timon

Your browser half runs on Timon's own React, version 19: `react` and `react-dom` resolve to the copy the interface uses, so your elements are created by the same React that renders them. A plugin that keeps these modules external has nothing to change. Two things stop working:

- **A bundled React.** A browser bundle that embeds its own `react`, `react-dom` or the automatic JSX runtime (`react/jsx-runtime`) puts a second React in the page, and its hooks fail. Timon does not serve `react/jsx-runtime`: write `React.createElement`, as the [examples](examples.md) do, or compile JSX in classic mode (esbuild `jsx: 'transform'`, `jsxFactory: 'React.createElement'`, `jsxFragment: 'React.Fragment'`).
- **APIs React 19 removed.** `defaultProps` on a function component (use default values in the destructured props), `propTypes`, string refs (`ref="name"`), legacy context (`contextTypes`, `getChildContext`) and `element.ref` (read `element.props.ref`).

From `apiVersion: 20`, the `react` module also exports React 19's APIs by name: `use`, `useActionState`, `useOptimistic`, `useTransition`, `useDeferredValue`, `startTransition`, `forwardRef`, `useImperativeHandle`, `Children` and `isValidElement`. Declare 20 when you import one of them by name: an older Timon then refuses the plugin instead of loading a browser half that fails on the missing import. Reaching them through the default export (`React.useTransition`) also works on Timon 0.1.8 to 0.1.11, which already run React 19.

## Host entry

Export `apply(ctx)` and register routes or effects through the context. `ctx.router()` mounts routes beneath `/api/plugins/<encoded-id>/` and removes them when the plugin unloads. The `/-/` path prefix is reserved for platform endpoints. The router is an Express router. A handler may be `async`: if it throws or its promise rejects, Timon logs the error under your plugin's id and answers `500 {"error":"internal_error"}` without the error's message, and the daemon keeps running. An error carrying a 4xx `status` keeps that status. Catch the errors you can explain and answer them yourself: the generic 500 tells your user nothing.

Outside a route, the same holds for a promise nobody awaits (`void doWork()`), an `async` timer callback or an event listener that throws: the daemon logs the error under your plugin's id, keeps running, and posts one notification naming your plugin (at most once an hour, without the error's text). A listener of `ctx.events.on` that throws does not stop the other listeners of the event. Repeats of the same error within a minute are counted rather than logged one by one. This is a safety net, not error handling: the work that failed did not happen, so catch what you can recover from.

If you export `inject`, it may name only `kanban`, `missions`, `notify`, `storage`, `settings`, `events`, `http` and `host`. It may not name `db`, `bus` or another internal service. Requested permissions are separate from dependency injection.
