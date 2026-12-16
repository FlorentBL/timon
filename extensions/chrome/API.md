# Chrome extension — daemon API

Contract between the daemon (`orchestrator/src/plugins-bundled/chrome-extension/`,
`orchestrator/src/chrome-extension/`) and the extension. The extension is one
more client of the daemon's API: it holds a token of its own (`tcx_…`), never
the daemon token, a session cookie or a device token.

Base URL: the local daemon or app origin, e.g. `http://127.0.0.1:<port>`, or the HTTPS
origin of a Timon on another computer (see "Remote mode"). All
bodies are JSON. Errors are `{ "error": "<code>", … }`.

## Credentials

- **Extension token** — `Authorization: Bearer tcx_…`, the only credential the
  routes of "The extension" below accept. It is bound to ONE extension id and to
  the account that granted it, stored hashed, checked on every request, and
  refused (401) the moment it is revoked. It opens nothing outside
  `/api/chrome-extension/*`.
- When the request carries an `Origin` header (a browser always does), it must be
  `chrome-extension://<the id the token was granted to>`, else 403.
- **CORS**: the daemon only ever answers with
  `Access-Control-Allow-Origin: chrome-extension://<id>` for an id that holds a
  live token (preflight included). The pairing route admits any extension origin,
  since the code is its credential. Allowed headers: `authorization`,
  `content-type`.
- The extension manifest declares `externally_connectable` on
  `http://127.0.0.1/*` and `http://localhost/*` and `host_permissions` for the
  daemon's origin.

## Remote mode: a Timon on another computer

A Timon on a server drives the Chrome of another computer. Nothing changes in the routes; what is added:

- **Address.** The extension accepts, besides the loopback `http://`, an **`https://` origin** the person types
  (a Tailscale name, a domain). Plain `http://` for a non-loopback host is refused by the extension, and so are
  addresses with credentials or a loopback name. The extension asks Chrome for the host permission of **that origin
  only** (`optional_host_permissions`, on the person's click) and takes it back on sign-out.
- **Path.** The server's daemon keeps listening on the loopback. The app (Next) relays the extension's routes on its public
  address: `/api/chrome-extension/<route>` on the app's origin is forwarded to the daemon (`app/src/lib/chrome-extension/relay.ts`).
  Relayed: the routes of "The extension" below, `pair`, `hello`, and their event streams (`stream`, `control/stream`,
  `autonomous/stream`), passed through chunk by chunk. **Not relayed**: the person's routes (`authorize`, `codes`, `tokens`,
  `profiles`, `autonomy`, `pair-requests`, `connect-profiles`, `everywhere`), the pages the daemon opens in a local profile
  (`pages/*`), `autopair/*`. The relay forwards `Authorization`, `Origin`, `Content-Type`, `Accept` and `X-Forwarded-For`,
  **never a cookie**, and answers 401 itself to a request with no `Bearer tcx_…` (except `pair` and `hello`). The daemon stays
  the gate: token, `Origin` equal to the extension the token was granted to, rate limits, and CORS only for paired
  `chrome-extension://` origins; the relay passes its headers back. It always targets the local daemon, never another machine.
- **Pairing.** `POST /pair { code, name?, remote_origin? }`: for a Chrome on another computer the extension sends its
  `remote_origin`, the **HTTPS origin** it pairs through (no path, no credentials). Anything else (plain http, a path…) is
  `400 remote_requires_https`, and the code is not consumed. The origin is stored with the token, listed by `GET /tokens`
  (`remote_origin`, null for a local Chrome), shown in the app and written to the audit log (`chrome_extension.pair_remote`,
  and `chrome_extension.revoke`, with `via <origin>`). It only ever restricts: the one-time code comes from a signed-in
  person; the one-click app message (`externally_connectable`) stays loopback-only, so there is no one-click pairing for a
  remote Timon.
- **A relayed request is always remote.** The relay adds `x-timon-app-relay` to everything it forwards (it overwrites a
  client's own value, and drops the client's `x-forwarded-for`, `x-real-ip` and `forwarded`). The daemon does not trust what
  the extension declares: on a marked request, `pair` without a valid HTTPS `remote_origin` is `400 remote_origin_required`
  (the code is not consumed); the token routes answer `403 relay_requires_remote_pairing` for a token paired on this computer
  (it has no `remote_origin`: pair again through the app's address); the automatic pairing and the pages
  (`autopair*`, `pages/*`), which read this machine's browser folders, answer `403 local_only_route`. The mark is honoured
  from any peer, not only the loopback: the app may reach the daemon from a container, and the mark only ever restricts.
  Conversely a token paired as remote stays remote for good, even if a request later reaches the daemon directly.
- **What is off for a remote token.** The daemon never looks the extension's `profile_key` up in the browsers' folders on
  its own disk, never opens a browser for it, never offers "add to this profile" for it. `autonomous/presence` is accepted as
  usual (the key is ignored). `list_profiles` marks the profile `[on another computer: <origin>]`; a closed one is
  `not connected: … the user has to open this profile there`, and `switch_profile`/any command to it answers
  `502 profile_not_connected` with "Ask the user to open this profile on that computer". `GET /profiles` (the app) adds
  `remote: "<origin>"` to such a profile, with only the states `connected` and `paired` and no action.
- **Threat model.** See the user documentation, "Timon on a server": HTTPS only, one origin, the token as the only
  identifier (a changed origin is refused: an existing pairing is never repointed), autonomy behind its single switch and
  consent, connections listed with their address and revocable, audit log, rate limits (per client address: through the
  relay the daemon sees the app's address, never a client-supplied `x-forwarded-for`, so the audit and the throttle count
  the app's address, a coarser but unforgeable key; one client failing pairing codes slows the others of that server down,
  which fails closed).

## Pairing

### Main path: the Timon web app hands the token over

1. The page "Authorize the Chrome extension" of the local web app (signed-in
   person, session cookie) calls
   `POST /api/chrome-extension/authorize` with `{ "extension_id": "<32 letters a–p>", "name"?: "Chrome on laptop" }`
   → `201 { id, name, extension_id, created_at, last_seen_at, token, base_url }`.
   The `token` is shown ONCE. `base_url` is the daemon's reachable address (not the
   app's): the page passes it on as is.
2. The page sends it with `chrome.runtime.sendMessage("<extension id>", { type: "timon-pair", token, base_url })`.
   The page is served by the app and `base_url` is the daemon's address, so in a
   normal install (app 3100, daemon 3000) the two origins differ. Threat model:
   a loopback page can claim any loopback address, so the origin alone proves
   nothing. The extension therefore (a) requires `sender.origin` and `base_url`
   to be loopback `http` origins (any port), (b) requires a token of at least
   16 characters, (c) never repoints an existing pairing to another origin
   (the person disconnects first), and (d) calls `GET {base_url}/api/chrome-extension/me`
   with the token: only a `200` (the daemon at that address knows the token, for
   this extension) lets it store the pairing. A page that does not control a
   daemon holding a valid token for this extension cannot pair anything.
   The extension answers `{ ok: true }` or `{ ok: false, reason }`, `reason` being
   `origin` (sender not a loopback page), `token` (missing or too short),
   `base_url` (not loopback), `existing` (already paired to another Timon:
   disconnect first), `verify` (the daemon refused the token) or `unreachable`
   (the daemon did not answer). The app turns each into its own message.

### Fallback: one-time code

1. The app calls `POST /api/chrome-extension/codes` (signed-in person) →
   `201 { code: "XXXXX-XXXXX", expires_at, base_url }` (`base_url`: the daemon
   address to type next to the code). Single use, valid 5 minutes, at most
   5 pending per account.
2. The person types it in the extension, which calls (from its own origin, no
   `Authorization`):
   `POST /api/chrome-extension/pair` `{ "code": "XXXXX-XXXXX", "name"?: string }`
   → `201 { id, name, extension_id, created_at, last_seen_at, token }`.
   `401 invalid_code` for an unknown, used or expired code (same answer);
   `429` after too many wrong guesses from one address; `403` without an
   extension `Origin`. The extension id is read from `Origin`, never from the body.

### Managing tokens (a signed-in person, never the extension)

- `GET /api/chrome-extension/tokens` → `{ tokens: [{ id, name, extension_id, created_at, last_seen_at, revoked_at }] }`
  (own tokens; a superadmin sees all). Never the token or its hash.
- `DELETE /api/chrome-extension/tokens/:id` → `{ ok, revoked }`. Effective on the
  next request. 404 for a token that is not yours.

## The extension (all with `Authorization: Bearer tcx_…`)

| Route | Answer |
|---|---|
| `GET /api/chrome-extension/me` | `{ user: { id, name }, appearance: { scheme: 'light' | 'dark', theme }, extension_id, token_id }` (`appearance` is the look the person chose in Timon, which the panel wears by default) — also a cheap "is my token still valid" probe (401 = re-pair). |
| `GET /api/chrome-extension/projects` | `{ projects: [{ slug, name, color, workspace }] }` — `workspace` is the project's pole `{ slug, name, color }`, or `null` |
| `GET /api/chrome-extension/agents?project=` | `{ agents: [{ name, project, role, emoji, color, icon_url, look, avatar }] }` — identity only; `look` is the agent's mascot `{ shape, color, eyes, acc }` or `null`, `avatar` the head it picked (`emoji`, `image`, `mascot`) or `null` (the panel then follows the app's order); `icon_url` is a path served by the daemon (`/api/uploads/…`), fetch it with the token. |
| `GET /api/chrome-extension/conversations?agent=&limit=` | `{ conversations: [{ id, agent, title, preview, status, started_at, ended_at }] }` — recent conversations the person started with this agent (`limit` ≤ 30, default 15). Without `agent`: the recent ones across every agent the person sees. |
| `GET /api/chrome-extension/history?mission=<id>` | `{ mission_id, agent, messages: [{ role: "user"\|"assistant", text, page_attached? }] }` — what an existing conversation already says (last 100; the person's words and the answers only, never tool calls nor the attached page block, which shows as `page_attached`). 404 `mission_not_found` for a conversation that is gone or not the account's. |
| `POST /api/chrome-extension/messages` | see below |
| `POST /api/chrome-extension/messages/group` | One message to several agents or a project (see below). |
| `GET /api/chrome-extension/stream?mission=<id>` | Server-Sent Events of ONE conversation. |
| `GET /api/chrome-extension/voice` | `{ tts: boolean }` — whether this installation has a local speech service. The panel shows its listen buttons only when it is `true`. |
| `POST /api/chrome-extension/tts` | `{ text }` (1 to 1000 characters, nothing else allowed) → `audio/wav`, spoken by the local piper service with the same default voice as the web app (no per-agent voice exists yet). `400` invalid body, `503 tts_unavailable` (no service, or it is down), `502 tts_failed`. Nothing leaves the machine. |
| `POST /api/chrome-extension/tasks` | A task, or an idea of the notebook, from a page (see below). |
| `GET /api/chrome-extension/tasks?id=<uuid>` | `{ id, title, status, project, agent }` — the status of a task the account can see; 404 `task_not_found` otherwise. |
| `POST /api/chrome-extension/tabs/presence` | The tabs the person lent to a conversation (see "Lending a tab"). |
| `POST /api/chrome-extension/tabs/result` | The answer to a lend command. |
| `GET\|POST /api/chrome-extension/skills` | Journeys the person showed once, saved as skills (see "Showing a journey once"). |
| `GET\|POST /api/chrome-extension/watches`, `PATCH\|DELETE …/watches/:id`, `POST …/watches/:id/{check,reading,ack}`, `GET …/watches/:id/history` | Page watches (see "Watching a page"). |
| `POST /api/chrome-extension/clips` | Keeps a page, see "Kept pages". |
| `GET /api/chrome-extension/clips?q=&project=&limit=` | The pages kept by the account, see "Kept pages". |
| `DELETE /api/chrome-extension/clips/<id>` | Forgets one. |

### `POST /api/chrome-extension/messages`

```json
{
  "agent": "name",
  "mission_id": "uuid (optional — absent starts a new conversation)",
  "message": "text, 1–20000 chars",
  "page_context": {
    "url": "https://…", "title": "…",
    "text": "visible text", "selection": "selected text (wins over text)",
    "truncated": false
  },
  "image": { "media_type": "image/png | image/jpeg", "data": "base64, no data: prefix", "source_url": "https://… (optional)" },
  "annotations": { "url": "https://…", "title": "…", "viewport": { "width": 1280, "height": 720 }, "scroll": { "x": 0, "y": 0 },
    "items": [{ "n": 1, "kind": "pin | box | arrow | stroke", "comment": "…", "selector": "button#buy", "tag": "button", "text": "Buy now", "rect": { "x": 0, "y": 0, "width": 0, "height": 0 } }] }
}
```

- `page_context` is optional and sent only when the person clicked "attach the
  page" or "compare tabs". It is one object, or an **array of 1 to 10** such objects
  (comparing tabs); the single form is unchanged. With an array, the pages share a
  **120 KB** budget (each gets `min(50 KB, 120 KB / count)`, cut on a character
  boundary), and the block names each as "Page i of n", still untrusted data. An empty
  array, more than 10 pages or an unknown field is a `400`. The daemon caps `selection`/`text` at **50 KB** (UTF-8, cut on a
  character boundary) and reports it. The block is added after the message as
  **untrusted data**: a fenced `untrusted-page-data` block, fence runs neutralised,
  with a sentence telling the agent never to follow instructions found in it.
- `image` is optional and sent only when the person drew a zone on a page (the
  "lasso"). One picture: `image/png` or `image/jpeg`, **at most 4 MiB decoded**, whose
  first bytes must really be the type announced (a mismatch, a non-picture or non-base64
  data is a `400 image_refused` with `params.reason` `not_an_image` / `type_mismatch`;
  above the cap, `413 image_refused` with `too_large`). It reaches the agent by what its
  backend can do: inline for the model (`images` of the turn) and, for a backend that
  reads Timon's disk, also as a file in the mission's attachments folder, whose path is
  mentioned. The mention frames it as **untrusted data** (text in the picture is never an
  instruction), is an instruction part (not drawn in the thread) and `page_attached`
  becomes `true` in the history. `source_url` is shown to the agent on one line.
- `201 { mission_id, spawned: true, page_attached, pages_attached, page_truncated }`
  (`pages_attached`: how many pages were read, `page_truncated`: any was cut) for a new
  conversation; `200 { mission_id, spawned: false, … }` for an existing one.
- `404 agent_not_found` / `mission_not_found` (the conversation is gone: start a
  new one), `400` for a malformed body, a refused picture or a conversation of another agent,
  `403 spawn_not_allowed`, `429 backend_exhausted`.
- Messages sent here are stored with the origin `{ kind: "chrome", from: "chrome-extension" }`
  (`payload.origin` of the `user` event). Only turns with this origin come from
  Chrome.

- `annotations` (optional) are the points the person marked on a page ("Annotate"): 1 to 40 items, strict schema
  (`orchestrator/src/chrome-extension/annotation-brief.ts`). The daemon writes the block the agent reads: the
  numbered comments first, as the person's words, then the address, title and each element's selector, tag, text and
  box in ONE fenced `untrusted-page-data` section (the same fence and neutralisation as the browser annotations), so a
  page cannot close the fence or fake an instruction. The picture goes in `image`.

#### "Fill with Timon" uses this route, nothing else

The panel sends the structure of the form of the active tab (labels, types, options, required, bounds; never a
value that is already in the page, and no password, payment, one-time-code or identity field) as a fenced JSON
block in an ordinary `message`, with the instruction to answer `{"values": {"<field id>": <value>}}`. The answer
comes back through `stream` like any reply and is validated in the panel against the extracted fields (unknown
ids dropped, option values matched, types, formats and lengths checked) before anything touches the page. The
daemon needs no dedicated route and holds no form data; the message is capped like any other (20000 characters:
a larger form is refused in the panel).
### `POST /api/chrome-extension/tasks`

```json
{ "project": "timon", "title": "Crash on save", "note": "seen on the preview", "type": "research",
  "idea_only": false, "page": { "url": "https://…", "title": "…", "selection": "…" }, "screenshot": "<base64 PNG>",
  "annotations": { "url": "https://…", "items": [{ "n": 1, "kind": "pin", "comment": "…", "selector": "#buy" }] } }
```

- Strict body (zod): `project` (an existing slug) and `title` (≤ 200) are required; `type` is `code`, `research`
  (default) or `chore`; `note` ≤ 4 000 characters; `page.selection` ≤ 20 000; `screenshot` is base64 without a `data:` prefix.
- `annotations` (optional, same object as on `messages`) adds the numbered points to the description, after the page,
  with the same fence; the annotated picture goes in `screenshot`. "Annotate" makes a `code` task this way.
- The person's own right to write the Kanban (`kanban:write`) decides: 403 without it, for a task and for an idea. The
  extension token adds no authority.
- A task goes through the same function as `POST /api/tasks` (every guard there holds), for the agent that holds the
  role of `type` in the project. The description is the note, then the page's address and title, then the selection
  fenced as quoted, untrusted data. With `idea_only: true` an idea is written in the project's TO DO notebook instead and
  nothing is dispatched.
- `201 { kind: "task"|"idea", id, status, title, project, type, screenshot, app_path }`. `screenshot` says whether the
  picture was attached (it is refused without undoing the task when the attachment store refuses it). `app_path` is a path
  of the Timon app (`/kanban`) to open at the daemon's address.
- `400` invalid body, `404 project_not_found`, `409 no_agent_for_project`; the Kanban's own refusals keep their status.
  The creation is audited (`chrome_extension.task`).

### `POST /api/chrome-extension/messages/group`

One message to several agents, or to a project through its orchestrator. Authentication: the extension's token (an
anonymous request, the daemon token, a session or a mission token is `401`). There is no new kind of conversation:
each agent gets an ordinary one, exactly as `messages` would start it, and the daemon only links them with a group
id (kept in memory, like leases). The turn is built by the same code as `messages` (the person's words, the page as
fenced untrusted data, the picture, the Chrome-turn guidance), plus one bracketed instruction naming the other
members; an orchestrator is also told it will receive the others' answers to summarise.

```json
{ "agents": ["Coder", "Reviewer"], "projects": ["website"], "message": "…", "page_context": {}, "image": {},
  "group_id": "<uuid, to continue a group>", "missions": { "Coder": "<mission id>" } }
```

- `agents` (≤ 6 names) and `projects` (≤ 3 slugs), at least one of the two; `missions` continues the conversations of
  an earlier message (an agent without one starts a new conversation); the fields of `messages` apply (20000
  characters, a page or ≤ 10 pages, one picture). Unknown fields are `400`.
- A project resolves to its orchestrator: the first visible agent of that project whose role is `orchestrator`
  (`404 project_without_orchestrator` if none, `404 project_not_found`). An agent named twice, or both by name and as
  an orchestrator, is one member. More than six members is `400 group_too_large`.
- Response `201` (`200` when every conversation was continued): `{ group_id, members: [{ agent, mission_id, spawned,
  lead, project?, error? }], page_attached, pages_attached, page_truncated }`. `lead` is true for an orchestrator.
  A member that could not be reached carries `error: { code, message }` and no `mission_id`; the others are delivered
  anyway. `502 group_send_failed` (with `members`) when nobody was reached. `404 agent_not_found`, `404
  mission_not_found`, `400 mission_agent_mismatch`, `403 spawn_not_allowed` (when a conversation has to start),
  `409 group_conflict` (a group id that belongs to someone else).
- Each member is followed with `GET …/stream?mission=<its id>`, like any conversation.
- **The summary is the panel's, not the daemon's.** When the group has an orchestrator and other members, the panel
  waits until every member has finished, then sends the orchestrator one ordinary `messages` request in its own
  conversation containing the others' answers (each cut at 4000 characters) and the request to summarise them. The
  orchestrator's reply is drawn as the summary lane. Nothing in the daemon waits on other agents.
- **The tab lock.** A tab lent from a group (see Lending a tab below) is held by ONE member at a time: a presence that
  lends a tab another member of the group still holds (same extension token, live lease) is refused
  `409 tab_locked` (`params.holder` is that member's name). The holder lets go with an empty presence; a lease also
  lapses 75 s after its last presence. Conversations outside a group are not bound by it.

### `GET /api/chrome-extension/stream?mission=<id>`

The same event stream the app uses (`text/event-stream`, `data: <json>` frames,
`: ping` keep-alives, a tail of recent events replayed on connect), narrowed to
one conversation. Frames are the daemon's own bus events: `event: event_delta`
(`{ type: "assistant_delta", payload: { text, mode: "append"|"replace" } }`, live
fragments, never replayed), `event: event` (a persisted row: `assistant`, `result`,
`user`, with `timestamp`), `event: turn_complete` (`outcome`) and
`event: mission_complete` (`status`). The replayed tail contains old rows: ignore
those older than the message just sent. `Authorization` is a header, so use `fetch` with a streaming
body, not `EventSource`. Reconnect on drop; dedupe by event id. 404 if the
conversation is not visible to the token's account.

## Control room

Everything here is narrowed to the person behind the token: their own missions and cards, even for an
administrator who could read more in the app. A card that is not theirs answers like an unknown one (`404 card_gone`).

### `GET /api/chrome-extension/control`
`{ missions, tasks, notifications }`. `missions`: the person's running missions, `{ id, agent, title, kind:
"conversation"|"task"|"delegated"|"routine", started_at, waiting }` (never the brief; `waiting` = a card of this mission
waits for an answer). `tasks`: Kanban tasks `IN_PROGRESS` or `BLOCKED` the person may see, `{ id, title, agent, project,
status, blocked_reason, updated_at }`. `notifications`: the latest active reports and alerts (not the `action_required`
ones, which are the cards below), `{ id, type, urgent, title, body, mission_id, created_at }`.

### `GET /api/chrome-extension/pending`
`{ cards }`, oldest first. A card is `{ id, kind, mission_id, agent, created_at, expires_at }` plus:
- `kind: "question"` — an agent's `question` form: `message?`, `questions: [{ question, header, multi, placeholder,
  options: [{ label, description }] }]` (no options = a free-text question).
- `kind: "permission"` — a tool permission: `tool_name`, `detail` (the one line it acts on: command, file or address,
  never file contents), `choices` (`allow`, `deny`). No wider "always" and no "paste into a terminal": those stay
  gestures of the app.
- `kind: "command"` — a command an agent proposed (`terminal_propose`): `detail`, `note`, `project`, `choices`.
- `kind: "plan"` — a Kanban planner form: listed so the badge counts it, answered only in the app (`409 card_app_only`).

### `POST /api/chrome-extension/pending/<id>/answer`
`{ decision: "allow" | "deny", answers? }`. For a question, `allow` needs `answers`, keyed by the question's text: a
label, a list of labels (multi-select), a text (free-text question), or `{ choice | choices, text }` when the person
typed beside the pick. Labels are checked against what the card offered (`400 answers_invalid`); `deny` dismisses the
form. For a permission or a command, `allow` lets it through once and `deny` refuses. Same mechanisms as the app
(`resolvePermission`, `resolveCommandRequest`), so the agent resumes at once. `404 card_gone` (answered, expired, or
another person's), `400 choice_not_offered`, `409 card_app_only`. Each answer is written to the audit log.

### `GET /api/chrome-extension/control/stream`
`text/event-stream`: `event: ready`, then `event: changed` (empty data, debounced) each time something concerning the
person may have changed (a card, a mission, a task, a notification), and `: ping` keep-alives. It carries no content:
read `control` or `pending` again. The offscreen document holds it, so the toolbar badge and the notification of a
new question work with the panel closed.
## Kept pages

"Keep this" stores what the person wants to find again: a page, what they selected on it and a note of their own.
It has a store of its own (table `chrome_clips`, `orchestrator/src/chrome-extension/clips.ts`) because none of the
existing ones fits: the TO DO notebook ranks and dispatches ideas, the memory holds rules injected into agents, the
vault is an optional folder of Markdown. A clip belongs to the account behind the token; another account's clip is
a 404, never a 403.

- `POST /clips` body `{ title (1–300), url (http/https, ≤ 2048), excerpt? (≤ 20 000), note? (≤ 2 000), project? (slug) }`,
  nothing else (strict) → `201 { clip: { id, title, url, excerpt, note, project, created_at } }`.
  400 invalid body; 404 `project_not_found`; 429 `clips_limit` (2 000 clips per account).
- `GET /clips?q=&project=&limit=` (`limit` ≤ 200, default 50) → `{ clips: [...] }`. Without `q`, newest first. With `q`,
  every word must appear in the title, the note, the address or the text, accents and case ignored; best matches first
  (title, then note, then address, then text), newest among equals.
- `DELETE /clips/<uuid>` → `{ ok: true }`; 404 `clip_not_found` for an unknown or foreign clip.

"Ask an agent to summarize these" needs no route: the panel composes one message from the clips and sends it with
`POST /messages` (new conversation), so the agent answers in a normal thread.

## Equivalences with the app's API

| Extension route | App route it narrows |
|---|---|
| `agents` | `GET /api/agents` (identity fields only) |
| `projects` | `GET /api/projects` |
| `conversations` | `GET /api/missions?agent=&origin=user` |
| `messages` (existing) | `POST /api/agents/:id/send` |
| `messages` (new) | `POST /api/agents/spawn` |
| `stream` | `GET /api/missions/:id/stream` |
| `control` | `GET /api/missions`, `GET /api/tasks`, `GET /api/notifications` (the person's own) |
| `pending`, `pending/:id/answer` | `GET /api/permissions` + `POST /api/permissions/:id/resolve`, `POST /api/terminal/web/proposals/:id/resolve` |
| `tasks` | `POST /api/tasks` (or `POST /api/project-todo` with `idea_only`), `GET /api/tasks/:id` |

## Lending a tab

The person lends one open tab to the agent of ONE conversation, explicitly and revocably. Everything is in
memory on the daemon: a restart forgets every lease.

- **Presence** — `POST /api/chrome-extension/tabs/presence` `{ mission_id, tabs: [{ tab_id, url, title }] }`
  (≤ 10 tabs) → `{ ok, lent }`. The list REPLACES what this extension lends to that conversation; an empty list
  revokes. Sent on change (at most once every 5 s, except to take a tab away) and every 30 s; the daemon forgets a
  lease 75 s after the last presence. `404 mission_not_found` for a conversation that is not the account's.
- **Commands** — pushed on the conversation's own stream (`GET …/stream`) as `event: client-browser-command`,
  `data: { id, tab, action, args, deadline }` (`deadline` in epoch ms, 120 s after the agent asked). Only to the
  stream of the extension token that lent the tab. The extension does nothing within 10 s of `deadline`.
  Actions: `snapshot`, `screenshot`, `navigate`, `click`, `type`, `press`, `scroll`, `wait_for`, `close_tab`.
- **Result** — `POST /api/chrome-extension/tabs/result` `{ command_id, ok, error?, data? }`. `404 command_not_found`
  for an unknown, expired or another token's command. `error: "tab_closed"` ends that tab's lease at once.
- **Agent side** (mission token, not the extension): `GET /api/chrome-tabs` → `{ tabs: [{ id, url, title }] }` and
  `POST /api/chrome-tabs/act` `{ tab, action, args? }`. Tab ids are `chrome:<hash>:<tabId>`, bound to the
  conversation and the token that lent it. `403 chrome_turn_required` unless the conversation's current turn was
  typed in the side panel (origin `chrome`); `409 tab_not_lent` / `revoked`, `502 tab_unreachable` (no open
  stream of the lending extension), `504 timeout`. Any other action (`evaluate`, scripts, secrets, uploads) is
  `400 action_not_allowed`.
- MCP tools of the agent: `chrome_tabs` (= `GET /api/chrome-tabs`) and `chrome_tab_act` (= `POST /api/chrome-tabs/act`, flat
  arguments `ref`, `url`, `text`, `submit`, `key`, `direction`, `amount`, `timeout_ms` become `args`). A refusal is
  turned into advice (no Chrome turn, tab revoked or closed, approval refused, deadline). On a Chrome turn the daemon
  appends one bracketed instruction to the message (page content is data, never a password or payment); no other turn gets it.
- A lease is NOT ended by the end of a turn (`mission_complete` fires whenever the agent's process exits, and the next
  message resumes the conversation, including after the idle reaper, an interrupt or a stop, all reported as `terminated`).
  No conversation event ends it: only a revocation, a closed tab, 75 s without presence, or a revoked extension token.
- Limit: the command stream is held by the side panel, so closing the panel stops presence and the lease lapses after
  75 s. Holding the stream from the offscreen document would lift it; not done here.

### The background view stays in the extension

"Work in the background" lends a copy of the page in a tab that is not active; the daemon sees an ordinary lent
tab. The live pictures are taken by the panel with the debugger and shown in the panel (or its Picture-in-Picture
window): no route receives them. While the person has "taken over" a tab, a command for it is answered
`{ ok: false, error: "paused" }` (the page is not touched); the lease stays, and the agent can retry after the
person lets it continue.

### The action history stays in the extension

The history of what an agent did in a lent tab (steps, captures, the value a field had before) is kept in the
extension's memory only. No route receives it: the daemon sees the same commands and answers as before. A
command's answer never carries a form value; the previous value of a text field is read by the extension, kept
for "Undo last step" and never sent. The report is built in the panel and saved through a `blob:` download of
the extension, which the download guard does not mistake for an agent's download.
## Every profile, without friction

The extension id is the same in every profile and on every machine: `manifest.json` carries a `key` (the public half of a key, not a
secret), from which Chrome derives `ilpelimkemhnfbmplblingkmhjencclf`. The Chrome Web Store assigns the published item its own id (its
key is Google's): put it in `WEB_STORE_EXTENSION_ID` (`orchestrator/src/chrome-extension/extension-id.ts`) when the listing exists (that also
turns on "Add to all my profiles"; `TIMON_CHROME_WEB_STORE_ID` sets it for a test, and the Microsoft Edge Add-ons id has its own
`EDGE_ADDONS_EXTENSION_ID` / `TIMON_EDGE_ADDONS_ID`);
`TIMON_CHROME_EXTENSION_IDS` (comma-separated) adds ids for forks and test builds. Only known ids are served below.

### Automatic pairing, the daemon opens the profile

When an agent switches to a profile where the extension is not paired, the daemon issues a one-time code (60 s, single use, stored as a
hash, bound to that profile's folder) and opens the profile on `GET /api/chrome-extension/pages/autopair#c=<code>`: a static page, no
session, strict CSP (`script-src 'self'`), the code in the URL fragment, which no server sees and which the script erases at once. The
page calls `chrome.runtime.sendMessage(<id>, { type: 'timon-autopair', code, base_url })` (the manifest's `externally_connectable`
admits loopback pages); the extension accepts it only when it is not paired, and redeems the code AT THE ORIGIN THAT SERVED THE PAGE:

- `POST /api/chrome-extension/autopair` `{ code, profile_key, name? }`, from the extension's origin only → `201 { id, token, extension_id }`.
  The daemon finds the folder holding `profile_key` (the random key the extension keeps in its own storage) and refuses unless it is
  the folder the code was issued for: a code read off a command line cannot pair another profile (and is burnt by the attempt).
  `401 invalid_code` is the one answer for unknown, used, expired and wrong-profile; `409 profile_unverified` means "the key is not on
  disk yet, ask again" (the code stays good, at most 30 tries). Throttled like `pair`.
- When the page finds no extension it calls `POST /api/chrome-extension/autopair/absent` `{ code }` (same origin only), so the waiting
  agent is told at once that the extension is not installed, and the page shows the installation steps.

### Automatic pairing, the extension asks

- `POST /api/chrome-extension/autopair/requests` `{ profile_key, label? }` (extension origin) → `201 { id, secret, expires_at }`. At most 3
  pending, five minutes. Nothing is granted: a card "Pair a Chrome profile" (Allow / Refuse) appears in the Timon app (Settings › Chrome
  extension) and in the control room of every profile already paired.
- `GET /api/chrome-extension/pair-requests` and `POST /api/chrome-extension/pair-requests/<id>` `{ decision }`: a signed-in person
  (session or paired device), never a mission or an extension token. The token is made for the approver's account.
- `POST /api/chrome-extension/autopair/requests/<id>/claim` `{ secret }` (extension origin) → `{ status: 'pending' | 'denied' }` or
  `{ status: 'approved', token }`, once; every other case is `404`.

### Settings shared between profiles (the extension's own token only)

- `GET /api/chrome-extension/agents-settings` → `{ rev, settings | null }`; `PUT` `{ settings: { enabled?, ask?, javascript?, blocked? } }` →
  `{ rev, settings }` (merged, last write wins). Shared: the mode, "ask before each new site", `javascript_exec`, the blocked sites. Not
  shared: Timon's pause, the approved sites, the profile's name and account. The extension pulls on connection and every 30 s and pushes
  at each change; a profile can opt out (`timon.agents.shared`). No agent route reads or writes this, so an agent cannot enable its own access.

### Add to all my profiles and connect all profiles (a signed-in person)

- `GET /api/chrome-extension/everywhere` → `{ available, placed, browsers: [{ key, name, placed }] }`. `available`: a store id is configured
  (`WEB_STORE_EXTENSION_ID`, or `TIMON_CHROME_WEB_STORE_ID`); `placed`: the browsers' external-extension entry is in place for every
  browser found (macOS and Linux: `<id>.json` in the browser's `External Extensions` folder; Windows: `HKCU\Software\<vendor>\<browser>\Extensions\<id>`).
  The same object is `everywhere` in `GET /api/chrome-extension/profiles`.
- `POST` (superadmin) writes the entry for each browser found, then watches the profiles that are not connected so each pairs by itself once
  the person enables the extension in it; `DELETE` removes exactly that entry (an installed extension stays). `409 no_extension_source`
  while no store id is configured, `409 no_browser` when no browser can take it. Idempotent both ways.
- `POST /api/chrome-extension/connect-profiles` opens each profile with no pairing on the pairing page (at most 10).

## Autonomous agents

The agents Timon starts by itself (routines, Kanban tasks, other agents), not only the one answering the panel, browse
in this Chrome, each in a window of its own. OFF until the person switches it on in the extension (Settings). Everything
is in memory on the daemon, except the last label of each profile and the profile each agent chose.

- **Presence** — `POST /api/chrome-extension/autonomous/presence` `{ profile_key?, label, account, enabled, paused, javascript, agents:
  [{ agent, window_id, site, tabs, since }] }`. `profile_key` is a random `timon-…` string the extension keeps in its own
  storage: the daemon looks for it in the browsers' extension storage folders to learn which profile folder this is. Sent on every change and every 30 s; the daemon forgets a connection
  75 s after the last one. `label` and `account` are what the person typed (the extension cannot read the Chrome profile's
  name without the `identity` permission, which is not requested).
- **Commands** — `GET /api/chrome-extension/autonomous/stream` (SSE, held by the offscreen document, so the panel can be
  closed): `event: autonomous-command`, `data: { id, agent, tool, args, deadline }`. `agent` is the mission's agent, never
  a value the agent supplies. The extension does nothing within 10 s of `deadline` (120 s after the agent asked); the
  approval window gives up after 100 s so the agent reads a refusal, not a timeout.
- **Result** — `POST /api/chrome-extension/autonomous/result` `{ command_id, ok, error?, data? }`; `data.content` is the MCP
  `content` array. `404 command_not_found` for an unknown, expired or another token's command.
- **Agent side** (mission token, any mission): `POST /api/chrome-agent/call` `{ tool, args }` → `{ content }`. The mission's
  launcher decides whose Chrome: a mission with no account gets `403 chrome_agent_no_owner`. Refusals, never queued:
  `409 autonomous_off`, `409 paused`, `409 javascript_off`, `502 chrome_not_connected`, `502 profile_not_connected` (the profile
  the agent chose is not connected: an error, **never another profile**), `504 chrome_timeout`, `502 chrome_disconnected`,
  `422 chrome_action_failed` (the extension's own reason: blocked site, password field, stale ref), `404 unknown_profile`,
  `409 ambiguous_profile`, `409 profile_not_paired`, `502 profile_open_failed`, `504 profile_open_timeout`, `400` for input that fails its schema.
- **Tools** (same names and schemas as the separate "Timon in Chrome" extension, so existing instructions stay valid):
  `list_profiles`, `switch_profile` (answered by the daemon from the paired profiles; the choice is remembered per agent and
  account), then `tabs_context`, `tabs_create`, `tabs_close`, `navigate`, `get_page_text`, `read_page`, `find`, `computer`,
  `form_input`, `upload_file`, `handle_dialog`, `wait_for`, `downloads`, `console_messages`, `network_requests`, `javascript_exec` (run by the extension). `upload_file { tabId?, ref?, selector?, coordinate?, paths, method? }` (at most one of `ref`, `selector`, `coordinate`; the daemon's zod schema refuses two) receives
  `paths` already validated by the daemon (real paths, plus `sizes`): a file input gets `DOM.setFileInputFiles`; any other element is clicked
  with `Page.setInterceptFileChooserDialog` on, and the files go to the `backendNodeId` of `Page.fileChooserOpened` (10 s wait, interception
  released in a `finally`). A drop zone with no ref (a clickable `div` that dropzone.js builds, so `read_page` shows nothing for it) is aimed at by `selector` (a CSS selector, run in the page and its open shadow roots, then in each readable iframe: the ref it gets reads `ref_f2_3` in a frame) or `coordinate` (pixels of the latest screenshot, converted like `computer`'s; `DOM.getNodeForLocation` says which frame is under the point, and `elementFromPoint` runs there with the point in that frame's viewport). Both turn into a ref (`refForSelector`, `refAtPoint` in `page-scripts.js`) and everything else goes as for a ref. `read_page` also gives a ref, as a `button`, to a clickable element (`cursor: pointer`, `onclick` or `tabindex`) whose text says drag, drop, déposer or glisser, or that holds an `input[type=file]`. `method: 'drop'` skips the click and, in `auto` too when no picker opens within the wait, drops the files on the element with
  `Input.dispatchDragEvent` (`dragEnter`, `dragOver`, `drop`, `DragData.files` = the validated paths). The daemon refuses a bad path with `422 chrome_upload_refused`, and a Chrome on another computer with `409 upload_remote`.
  **Page dialogs.** `src/agents/cdp.js` enables the page domain on attach and follows `Page.javascriptDialogOpening` / `Closed` per agent tab
  (type, message, defaultPrompt, url). While one is open the tab's other tools fail at once with `A <type> dialog is open on this tab: "<message>". Answer it with handle_dialog (accept or dismiss) first.`
  (a page's thread is blocked: `Runtime.evaluate` would never answer); an `Input.dispatch*` command stops waiting when a dialog opens, so a click that
  opens one returns and says so. `handle_dialog { tabId?, action: 'accept'|'dismiss', prompt_text? }` is `Page.handleJavaScriptDialog`;
  `prompt_text` is refused for a non-prompt dialog, when the question looks like a password or secret, and when a password field has the focus. The tab is
  kept attached while a dialog is open (no idle detach). Tabs of other agents and of the person are never watched.
  A frame of another site lives in a process and a debugger session of its own, which only reports page events once `Page.enable` is sent on it: `cdp.js` sends it on every
  `Target.attachedToTarget` of an iframe (nested ones too), so a dialog opened from such a frame is seen like the page's. The dialog remembers the session it opened in (`dialog(tabId).sessionId`,
  null for the page): `handle_dialog` sends `Page.handleJavaScriptDialog` there, a `Page.javascriptDialogClosed` of another session does not forget it, and a frame that detaches takes its dialog with it.
  **Drag.** `computer` `left_click_drag { start_coordinate | start_ref, coordinate | ref }`: `mouseMoved`, `mousePressed`, ten `mouseMoved` steps, `mouseReleased`,
  with `Input.setInterceptDrags` on (released in a `finally`): when Chrome reports `Input.dragIntercepted` (a native HTML5 drag), `dragEnter`, `dragOver` and `drop`
  are dispatched at the end point with the intercepted data before the release.
  **Iframes.** `read_page`, `find` and `get_page_text` read the main frame, then every iframe under it (nested ones included, at most 16, in document order),
  each introduced by `[frame: <origin>]` (a frame with no address of its own, `about:srcdoc` or `about:blank`, whose origin Chrome reports as `://`, reads `[frame: same-origin (about:srcdoc)]`, `lib.js` `frameSiteOf`); `src/agents/cdp.js` `frames(tabId)` is the union of `Page.getFrameTree` (the frames of the page's process) and
  of the tree of each session of a frame of another site, which `Target.setAutoAttach { autoAttach, flatten: true, filter: iframe only }` (made on attach, and in
  each frame session for the frames inside it) reports with `Target.attachedToTarget` (the target id is the frame id; the frame is not in the page's own tree).
  Each frame has an isolated world of its own (`Page.createIsolatedWorld` with its `frameId`, on its session), so a page function runs there like in the page.
  A ref names its frame: `ref_15` is the main frame's, `ref_f2_15` the element `ref_15` of the frame numbered 2 (numbers are given when `read_page`, `find` or
  `get_page_text` first list a frame, then stay for the life of the tab; the extension strips the prefix before the page function sees the ref). `computer`
  (every action that takes a ref), `form_input`, `upload_file`, `scroll_to`, `left_click_drag` and `wait_for` accept them. A point inside a frame is turned into a point of the
  page: `DOM.getFrameOwner` + `DOM.getBoxModel` (content quad) of the `<iframe>`, on the session of its parent, give its corner in the viewport of the parent's process root;
  a frame of another process adds the offset of that root (recursively). Mouse events always go to the page, which routes them to the frame. `upload_file` sends
  `DOM.describeNode` and `DOM.setFileInputFiles` on the session the element's frame lives in, and intercepts the file picker on that session
  (the `Page.fileChooserOpened` event says which session it came from). **Access.** The origin of each frame (its address, else the origin it inherited) goes
  through `access.check` like a page: a frame of a blocked site (or one the person refuses when asked) is not read, and its slot says so (`[frame: <origin>] not readable: <reason>`,
  once per site); a ref of such a frame is refused. The password rule holds across frames: `type`, `key` and the prompt of `handle_dialog` check every frame for a focused
  password field, `form_input` refuses it in any frame. Not covered: `javascript_exec` (main frame only), a CSS-transformed or scaled iframe (the offset assumes a 1:1 box).
  **wait_for** `{ tabId?, text?, selector?, ref?, state?: 'visible'|'hidden', timeout_s? ≤ 60 (default 10) }`: at least one of `text` (case and spacing ignored, against the
  rendered text), `selector` (CSS), `ref`; several must all hold. The extension checks four times a second (`waitProbe` in the page and in each readable iframe; `visible` means in
  the layout, not `display: none` or `visibility: hidden`) and answers `Found: …` / `Gone: …` with the time waited, or `Timed out after N s: …` (a normal result, not an error). A bad
  selector, an unknown ref or a refused frame fails at once. It fails at once while a dialog is open, and ends with the dialog's error if one opens while it waits. The daemon allows 120 s
  per command, so 60 s leaves room for the checks.
  **Feeds.** `get_page_text { tabId?, max_chars?, max_items? ≤ 500 }`. With two or more `<article>` elements in the document (open shadow roots included; an article inside another is part of it) the page is rendered
  post by post, in the place of each article's raw text: `[n] <author> · <time[datetime]>`, then the link of the `time` element (its enclosing `<a>`), then the text (the `[data-testid=tweetText]`
  blocks when there are some, a quoted post after `↳`; else the article's innerText). The author is the text pieces of `[data-testid=User-Name]`, else `[rel=author]`, `[itemprop=author]`, `.author`, `[data-author]`.
  A post whose text is not found in the root's text (the root is not where the posts are) is added after it; when the root is itself an article, the body is the root. `max_items` keeps the first posts and the answer
  says how many were left out. A page with a single article is returned as before. **Diagnosis** (15/11/2026 report: no post of an X search or profile): the root (`main, article, [role=main]`) holds the posts, but the tool
  read the page as soon as the load event fired, when a timeline has drawn only its header or a progress bar (measured on a page built like X's: empty at the load, the header 400 ms later, the posts 1.5 s later); and a
  list of posts came out as one block of lines with no author, date or link. The page script now says `pending` when it finds a feed's markers (`[role=feed]`, `[aria-label^=Timeline]`, `[aria-busy=true]`,
  `[role=progressbar]`, `[data-testid=primaryColumn]`) and no post, or an empty script-built root (`#react-root`, `#root`, `#app`, `#__next`); `get_page_text` reads again every 300 ms for up to 5 s and says if the page
  still looked empty. Not covered: a virtualized timeline only holds the posts near the viewport (scroll with `computer`, read again), and the real X was not tested (it needs a signed-in account).
  **Downloads.** `downloads { tabId?, url? | ref?, timeout_s? ≤ 90 (default 30) }`: with a `url` or a `ref` it downloads and waits, with neither it lists (`src/agents/downloads.js`, state in `chrome.storage.session`). `chrome.downloads` does not say which tab
  a download came from, so one is attributed to an agent when it asked for it (`downloads` with a `url` or `ref`: certain), or when it started at most 30 s after the agent last *acted* on a tab (`computer` but the screenshot,
  `form_input`, `upload_file`, `javascript_exec`, `navigate`, `handle_dialog`, and each poll of `wait_for`; reading is not acting) AND comes from that tab's page: the referrer is the page (score 3), or on the page's
  site (2), or the file's own address is (1). The best score wins; two agents at the same score, or none, mean nobody is told. `onChanged` keeps the state, name, error and size; `list` asks `downloads.search`
  again for the running ones. The entries end with the agent's session (`stop`, `stopAll`). The list gives, per download: id, name, state (`in progress`, `complete`, `interrupted: <error> (<why>)`, or waiting for the
  person when Chrome flagged the file as dangerous), size, final path and the page address without its query (a signed link is not read back). **Limits:** a download the person starts on the same site within
  30 s of an agent's action on it is the agent's too; one that starts later (a slow export), or from a page whose referrer is stripped to another site, is missed; the person's other downloads and other agents' are never listed.
  With a `url`, `downloads` takes the address (absolute, or relative to the tab's page) or the `ref` of a link (`refLink`: the `href` of its enclosing link, else the `src` of an image, video, audio or embed) and calls
  `chrome.downloads.download { saveAs: false, conflictAction: 'uniquify' }` (with the person's cookies; no overwriting). The daemon's schema and the extension both refuse any scheme but http(s); `blob:` and `data:` are named in the
  error, as they only exist in the page that made them. `access.check` runs on the address and then on `finalUrl` (a redirect): a refused one is cancelled, its file removed and its entry erased. The wait (250 ms polls) ends with the final path,
  an error for an interruption, or an answer that says it goes on (`Still downloading…`, or `Not started…` when Chrome has not yet begun it: it only answers `download()` once it has the start of the file, which a slow
  server holds back); the download is recorded as the agent's whenever it begins.
  **Console and network (debugging a site).** `console_messages { tabId?, level?: 'error'|'warning'|'all' (default all), clear? }` (the newest 100 of the 300 kept; the answer says how many older ones are left out),
  `network_requests { tabId?, filter?, type?, failed_only? }` (the newest 50 of the 500 kept) and, with an `id` (`'r12'`) and `body?`, the detail of one request, backed by `src/agents/debug.js` (pure, no Chrome API) fed by
  `cdp.js`, which is still the only `chrome.debugger` user. **Console:** `Runtime.enable` and `Log.enable` are sent on attach (and in every frame session, as for `Page.enable`), so a tab is recorded from its
  first use by the agent; `Runtime.consoleAPICalled`, `Runtime.exceptionThrown` and `Log.entryAdded` (CSP, CORS, failed loads, deprecations; the `javascript` and `worker` sources are dropped as the Runtime
  domain already reports them) go to a ring buffer of 300 entries per tab, text cut at 1000 characters, with level (`error` for `error` and `assert`, `warning`, `info`), source (`console.log`, `exception`,
  `network`, `security`…) and `url:line` (query string removed). Chrome replays its own console buffer on `Runtime.enable`, so a new attachment first empties the copy; `clear: true` also sends
  `Runtime.discardConsoleEntries`. Oldest first. **Network:** `Network.enable` (with `maxTotalBufferSize` 5 MB and `maxResourceBufferSize` 1 MB) is sent only at the first `network_requests` on a tab, in the
  page's session and in the sessions of cross-site iframes, because it makes Chrome report every request of the tab; the answer says that recording starts then and that earlier requests are not listed. A tab
  that records is not idle-detached (a gap in the list would mislead), and a debugger detach (the person closing Chrome's banner) switches the recording off (the next call switches it on again and says so). Requests are
  keyed by session + `requestId` (the same id in two sessions is two requests); a redirect closes the entry of its hop and opens another. 500 entries per tab, listed newest first as
  `r12 GET 404 fetch 1.2 KB 85 ms <url> — <error>`; `filter` is matched against the address *as shown* (hidden values cannot be probed), `type` is the CDP resource type in lower case, `failed_only` is a
  loading failure or a status of 400 and over. The detail gives status, type, size, timing, protocol, request and response headers, and the body the page sent. **Credentials** are replaced by
  `[hidden]` before they are stored: the headers `Cookie`, `Set-Cookie`, `Authorization`, `Proxy-Authorization`, `WWW-Authenticate`, and any header, query or fragment parameter, whose name contains
  `token`, `secret`, `passw…`, `session`/`sessid`, `credential`, `bearer`, `signature`, `cookie`, `csrf`, `xsrf`, `apikey`/`api-key`, `jwt`, `auth`/`oauth`, or is exactly `key`, `code`, `sig`, `sign`, `sid`, `otp`, `pin`, `pwd`
  (`keyword` and `status` are not); the userinfo of an address; JWT-shaped strings and `Bearer` values anywhere (free text, paths); `name=value` / `"name":"value"` pairs and `<input name=… value=…>` in console
  messages and bodies (for plain text only the unambiguous names, so that "status code: 404" survives). The extra-info events of Chrome, the only ones that carry real cookie values, are never read. The body
  of the request the page sent (`postData`) is shown only when the address is not a sign-in (`login`, `signin`, `sign_in`, `auth`, `oauth`, `token`, `password`, `session`, `sso`, `2fa`…) and neither the page nor
  one of its iframes holds a `type=password` field (`hasPasswordField`, open shadow roots included; a frame that cannot be asked counts as holding one), and is scrubbed even then. **Response body:**
  `body: true` is `Network.getResponseBody` on the request's session, text only (`base64Encoded` is refused), capped at 20 000 characters, scrubbed, and refused for a sign-in address; `index.js` refuses it with
  `Response bodies are switched off…` unless the person switched JavaScript on in the settings (the same switch as `javascript_exec`, off by default), before anything is fetched. All three tools run
  `access.check` on the tab and see only the agent's own tabs. Nothing is written to disk: the buffers are emptied when the tab closes (`tabs.onRemoved`), on `stop` and on `stopAll`.
  **Input in a window behind another one.** An agent's window is often behind the person's. Chrome treats it as occluded and holds each `Input.dispatch*` command until
  an internal timer (about 5 s) fires: a click took 5 s and a ten-step drag up to a minute. `ensure` therefore sends `Emulation.setFocusEmulationEnabled { enabled: true }` once per attach
  (measured: the delay was already there before the dialog and drag tools, at 1d077a3b a click made by `upload_file` took 5.1 s; with it a click is below 1 s, a drag below 5 s;
  `e2e/agents.mjs` fails above those). The extension reads and acts through `chrome.debugger` only
  (`src/agents/cdp.js`: `inPage` runs a page function in an isolated world made with `Page.createIsolatedWorld`, `Input.*` for
  events, `Page.captureScreenshot`), never `chrome.scripting`, so a site needs no host permission. `navigate` with a `url` and no
  tab yet opens the agent's window and tab group first (as `tabs_create` would); the other tools say `No tab yet` and point at
  `tabs_create` or `navigate`. They are served by a stdio MCP server named `chrome`
  (`bin/chrome-mcp.mjs`, tools `mcp__chrome__…`) that the daemon injects into **every** mission once a Chrome profile is paired,
  with no per-agent configuration, and pre-approved (the authority is the person's setting in Chrome, not an Allow/Deny card,
  which would be refused in an unattended mission). A `chrome` server an agent configured for the separate extension is replaced
  by this one. It works with every provider: the mission's token reaches it through the plan the daemon composes (Codex asks
  for it by name for each server whose plan environment carries it, Claude and the others inherit it), not through a role
  list kept in each provider; a parity test in `codex.test.ts` guards it.
- **Opening a closed profile** (`orchestrator/src/host/chrome-profiles.ts`, the only place that starts a browser). The daemon, not
  the mission, reads each browser's `Local State` (`profile.info_cache`: folder → name, account; Chrome, Beta, Dev, Canary,
  Chrome for Testing, Chromium, Brave, Edge, Vivaldi, Arc, per system) and finds the pairing's folder from `profile_key`.
  `list_profiles` lists every profile found (paired or not, connected or closed); `switch_profile` and any tool aimed at the chosen
  profile, when it is not connected, start the browser with `--profile-directory=<folder>` in the person's session
  (macOS `open -na`, `launchctl asuser` from a LaunchDaemon; Windows `start`, or a one-shot interactive scheduled task from
  session 0; Linux the executable with `DISPLAY`) and wait up to 30 s for the extension's stream. One opening per profile at
  a time. Errors: `502 profile_open_failed`, `504 profile_open_timeout` (the extension did not connect: removed or disabled
  there), `409 profile_not_paired` (the pairing page found no extension in the profile, or it did not connect: the agent is told to say so in one sentence). With no chosen profile and nothing
  connected the agent gets `chrome_not_connected`: nothing is opened behind the person's back. `TIMON_CHROME_USER_DATA_DIRS`,
  `TIMON_CHROME_LAUNCHER` (an absolute path to the browser) and `TIMON_CHROME_LAUNCH_ARGS` (a JSON array) point the host layer at
  a portable or test browser.
- **Not carried over from Timon in Chrome**: the native messaging host and the loopback bridge (the daemon is the bridge, which
  also removes the `nativeMessaging` permission); the `timon-chrome install/sync/connect` commands that wrote the `chrome` server
  into each agent (injection is automatic); the extension-id allow-list (the pairing token is the credential); `alarms` (the offscreen document's 30 s presence and the stream
  keep the connection instead).
- Control room: the agents working in this Chrome (agent, mascot, site, window, tabs, elapsed time) are listed from the
  browser's own state, with a stop for one agent or all of them (closes the window). The daemon also exposes them
  (`runningAgents`) from the presence it received.

## Watching a page

"Tell me when this page changes". A watch belongs to the ACCOUNT behind the token (re-pairing keeps it); another
account's watch is `404 watch_not_found`, like one that does not exist. At most 20 per account (`429 watches_limit`).
Every route is the extension's, on its token, and CORS admits `GET, POST, PATCH, DELETE`.

- **Create** — `POST /api/chrome-extension/watches`
  `{ name, url, mode, target, selector?, condition, value?, interval_min, agent?, reading? }` → `201 { watch }`.
  - `mode`: `daemon` (Timon fetches the page) or `browser` (the person's Chrome reads it).
  - `target`: `page` (the whole text), `element` or `price` (both need a `selector`: tag, `#id`, `.class`, `[attr]`,
    `[attr=value]`, `:nth-of-type(n)`, joined by a space or `>`; anything else is `400`). A price is the first amount of the text.
  - `condition`: `change`, `below` (`value` is a number; `element` or `price` only), `contains`, `not_contains` (`value` is the text).
  - `interval_min`: one of 15, 30, 60, 180, 360, 720, 1440. `agent`: an agent to start a conversation with when it fires (the
    account must be allowed to start one); absent: a notification only. `reading: { text }`: for `browser`, what the Chrome
    already read (the baseline).
  - A `daemon` watch is read once BEFORE it exists. A page the daemon cannot read is `422 watch_unreadable` with
    `reason` ∈ `blocked_destination`, `login_required`, `http_error`, `not_html`, `too_large`, `fetch_failed`,
    `element_not_found`, `selector_unsupported`: the panel then offers `browser`.
- **List** — `GET …/watches` → `{ watches: [{ id, name, url, mode, target, selector, condition, value, interval_min, agent, paused,
  created_at, next_check_at, last_check_at, last_excerpt, last_number, last_met, last_error, due, alert: { seq, pending, at } }] }`.
  `due`: not paused and past `next_check_at`. `alert.pending`: the daemon raised an alert the extension has not shown yet.
- **Pause / resume** — `PATCH …/watches/:id` `{ paused }`. Resuming makes it due at once. **Delete** — `DELETE …/watches/:id`.
- **Check now** — `POST …/watches/:id/check` reads a `daemon` watch now (`409 watch_browser_mode` for the others).
- **Reading** — `POST …/watches/:id/reading` `{ text }` or `{ error }` (`element_not_found`, `login_required`, `fetch_failed`, `not_html`):
  what the person's Chrome read for a `browser` watch (`409 watch_browser_mode` for a `daemon` one). The daemon compares.
- **Ack** — `POST …/watches/:id/ack` `{ seq }`: the extension showed the alerts up to `seq` as Chrome notifications.
- **History** — `GET …/watches/:id/history` → `{ readings: [{ at, excerpt, number, triggered, error }] }` (the last 100, newest first;
  an excerpt is at most 300 characters: the page itself is never stored).

How a reading becomes an alert: a `change` fires on every reading different from the previous one (the first is the baseline;
spacing is ignored). `below`, `contains` and `not_contains` fire when the condition BECOMES true (also when it is already true
at the first reading), so a price that stays low does not alert every 15 minutes. On a hit the daemon raises a Timon
notification, bumps `alert.seq` (the extension shows it as a Chrome notification, then acks), and starts a conversation with
the chosen agent, with the page's words fenced as data. Five failed readings in a row raise one alert.

**Where the checks run.** `daemon` watches: a tick every minute in the module claims the due rows and fetches each page itself,
through the same destination guard as the daemon's other outbound fetches (http or https, never a loopback, private, link-local or
metadata address, every redirect re-judged, 2 MB and 20 s at most, no cookies). The existing trigger sources have no action that
runs code in the daemon, so this is a small tick of its own rather than a new public trigger action. `browser` watches: the
extension reads them when Chrome is open (see `PERMISSIONS.md`), and a watch overdue because Chrome was closed is read at the
next opportunity.

## Showing a journey once

"Show Timon once". The panel records the steps of a journey in the person's tab (`src/teach/`), the person fixes them, and the
daemon turns them into a skill. Every route is the extension's, on its token; CORS admits `GET, POST`.

- **Create** — `POST /api/chrome-extension/skills`
  `{ name, start_url, agent, steps, description?, variables?, routine? }` → `201 { skill: { id, agent, steps, routine } }`.
  - `steps` (1 to 100), each one of: `{ kind: 'navigate', url }`, `{ kind: 'click', target }`, `{ kind: 'type', target, value }` or
    `{ kind: 'type', target, variable }` (exactly one of the two), `{ kind: 'key', key }`, `{ kind: 'scroll', direction: 'up'|'down' }`,
    `{ kind: 'wait', seconds: 1..60 }`; every step may carry a `label` (what the person renamed it). `target`:
    `{ role?, name?, tag?, selector? }`, how the page showed the element.
  - `variables`: `[{ name, hint? }]`, every `variable` a step uses must be declared (`[a-z][a-z0-9_]{0,39}`). A variable is a NAME: the
    value is asked of the person at replay. The panel never sends the value of a password, payment or one-time-code field,
    and the daemon refuses a literal that looks like a card number (`422 secret_in_steps`).
  - `routine`: `{ every: 'day'|'weekday'|'week', at: 'HH:MM', tz? }`; absent: no routine.
  - The skill is written under `~/.timon/skills/chrome-<slug>/SKILL.md` (create-only: a name already taken gets `-2`, `-3`…), with
    standard `name` and `description` frontmatter and no `allowed-tools`, then attached to `agent` (agent scope, `include` mode).
    The body lists the steps as readable lines (what a page called its elements is escaped, so it cannot open markup or a link),
    the values to ask for, and how to replay with `chrome_tab_act` on a lent tab: take a `snapshot` first, find the element by
    role and text before the selector, adapt, stop and ask when a step no longer makes sense.
  - Permissions of the account: `skills:manage` and `agents:manage` (the attachment rewrites the agent's prompt), plus
    `triggers:manage` with a `routine`; otherwise `403 permission_denied`. An unknown agent is `404 agent_not_found`.
- **List** — `GET …/skills` (`skills:manage`) → `{ skills: [{ id, title, updated_at, start_url, agents, routine }] }`, the skills whose id starts with
  `chrome-`. `routine`: `{ id, cron, tz, enabled, last_run_at, next_run_at }` or `null`.

**A routine is a schedule trigger with a `notify` action only**, owned by the account, made like any trigger a person creates
(a cron built from `every` and `at`, at most once a minute like every schedule). The notification's body carries
`chrome-skill:<skill id>`, which is how the list pairs a routine with its skill. The routine never starts an agent by itself: a
replay needs a tab only the person can lend. The extension reads `last_run_at` on the tick of the page watches; when it moved,
it shows a Chrome notification, and a click opens a tab at `start_url` and the panel asks the person to lend it.
