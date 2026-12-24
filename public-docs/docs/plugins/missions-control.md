---
title: Controlling missions
sidebar_position: 13.8
---

Beyond starting a mission, your plugin can act on one that already exists — send it a follow-up, stop it, summarise it, fork it, search the history, read its trace — and follow its life through events. Requires `apiVersion: 10`.

```json
"timon": {
  "id": "acme-ops",
  "apiVersion": 10,
  "permissions": ["missions:control", "missions:read", "events:subscribe"]
}
```

| Permission | Opens |
| --- | --- |
| `missions:read` | `ctx.traces.get` without span payloads and without what was said (mission prompts, channel metadata, mission summaries, message bodies, task descriptions, reports and block reasons come back empty; ids, agents, statuses, costs, senders, recipients, kinds and timestamps stay); events `mission_started` and `turn_complete` |
| `missions:control` | `send`, `kill`, `fork`, `stopScope` |
| `missions:transcript` | `search`, `summarize`; the full `ctx.traces.get` (mission prompts and channel metadata, mission summaries, message bodies, task descriptions, reports and block reasons); span payloads; the summary returned by `fork`; events `event` and `event_delta` |

`missions:transcript` is separate because it reads everything an agent and its user said.

## What you can see

Every call is bounded by the caller. In a route, you act on the missions of the account that made the request, and that account needs the right too (`fork` needs `missions:spawn`; `stopScope` needs `missions:stop` or `missions:spawn`). In a background job, you act only on the missions your plugin started. A mission outside that view answers `code: 'not_found'`, as if it did not exist. A request with no signed-in account (before setup) can read but never act (`code: 'forbidden'`).

`send` and `kill` are limited to the missions you can see and do not check any further right on the account: whoever can see a mission through your plugin can redirect or stop it. Declare `missions:control` only if that is what you want to offer.

## Reading missions

`ctx.missions.get(id)` and `ctx.missions.list(options?)` need `missions:read` and see exactly what the section above describes: the requesting account's missions in a route, the missions your plugin started in a background job or an event handler.

```js
const mission = await ctx.missions.get(missionId);     // undefined outside your view
const running = await ctx.missions.list({ status: 'running', agents: ['acme.coder'], limit: 20 });
```

`list` returns the most recent missions first, 50 by default. `agents` keeps only the missions of those agents (an empty list returns nothing), `status` only one status (`running`, `completed`, `failed`, `terminated`…). Both return the mission as Timon stores it, typed `unknown` in the SDK: read the fields you use (`id`, `agent_name`, `status`, `title`, `started_at`, `ended_at`…) defensively. Unlike `ctx.traces.get`, they also carry the mission's prompt (`mission`) and its `summary` under `missions:read` alone: never show them to another account.

## Acting on a mission

```js
// Follow-up turn. The chat shows it as coming from your plugin.
const { resumed } = await ctx.missions.send(missionId, 'Also run the linter.');

await ctx.missions.kill(missionId);                       // { outcome: 'killed' | 'closed' }, logged under your plugin's id

const { summary } = await ctx.missions.summarize(missionId);
const fork = await ctx.missions.fork(missionId, { to: 'acme.reviewer', message: 'Review this.' });

const { hits } = await ctx.missions.search('invoice 4412', { agent: 'acme.coder', since: '7d', limit: 20 });

// Technical stop of one agent or one project: running missions, inbox, open
// tasks and triggers. You stop your own rows only.
await ctx.missions.stopScope({ agent: 'acme.coder' });
```

- `send` takes up to 20 000 characters. If the agent is mid-turn it fails with `turn_in_progress`; if its process died, the mission is resumed in place (`resumed: true`) when its session is known, otherwise `not_running`. A backend out of quota fails with `backend_exhausted` — Timon does not switch backend behind your back.
- `send`, `fork` and `summarize` use the machine's AI subscription, so they go through the operator's `pluginPolicy.spawn` approval and quota, shared with `spawn` ([Permissions](permissions.md)).
- `fork` returns `missionId` and `cached`; `summary` is there only with `missions:transcript`.
- `search` accepts `agent`, `project`, `since`, `until` (an epoch, a date or `2h` / `7d`) and `limit` (30 by default, 200 at most). While the search index is still being built, `progress` says so: zero hits then does not mean "nothing".

## Starting a mission with more options

The `missions:spawn` permission is subject to [operator approval and quota](permissions.md#operator-policy). For an unsigned plugin, a superadmin can grant approval from the install sheet, the plugin's **Rights** section or the CLI. The approval is stored in `pluginPolicy.spawn.approved` in `timon.config.json`.

`ctx.missions.spawn` also takes `model`, `backend`, `extraSkills`, `extraMcp` and `allow` (extra pre-approved tools):

```js
await ctx.missions.spawn({
  agent: 'acme.coder', mission: 'Fix the build.',
  model: 'sonnet', allow: ['Bash(npm test:*)'],
});
```

Without `agents:privileged-config` on the calling account, and always in a background job, these may only restate what the agent already declares, with a model from the backend's catalogue. Anything wider fails with `code: 'override_denied'` and a message naming the cause.

### What a mission started by a background job may do

An agent keeps its rights however it is started. On Timon's own tools and API, a mission your background job starts can do what the same agent does when the person who allowed your plugin to start missions launches it: message other agents, create tasks, delegate. Nothing has to be declared, and a person is still the only one who can answer an approval card.

- **Whose rights.** The superadmin who allowed the plugin to start missions, or the one named for a plugin allowed by its signature; when nobody is recorded, the instance's only superadmin. With several superadmins and nobody recorded, the mission holds no right.
- **Read at every request.** The approval withdrawn, that account deactivated or the plugin switched off ends the rights at once, in the middle of a mission too.
- **Whose work.** The mission and the ones it delegates stay your plugin's: `ctx.missions` lists, reads, stops and continues them as before, and they stop with the plugin. The messages it sends and the tasks it creates belong to that person, so the agents working for them receive them.
- **Your code gains nothing.** `ctx.*` in the job sees your plugin's own rows only. A [mission that only reads](#a-mission-that-only-reads) still reaches none of Timon's tools, and a mission caused by another machine stays limited to reading and notifying.

A brief that carries text from strangers now reaches an agent that can act. Prefer `readOnly` when the agent only has to read, and mark what you quote as data.

### A conversation of its own (API 36)

By default, a mission your background job starts continues the latest conversation the agent had for your plugin. Pass `newConversation: true` when two missions must not know of each other, such as two requests from different people:

```js
await ctx.missions.spawn({ agent: 'acme.support', mission: brief, newConversation: true });
```

`ctx.missions.send` still continues that mission's own conversation. A mission started later without the option may resume it: pass it on every spawn that must stay apart. Anything but a boolean fails with `code: 'invalid'`. A `readOnly` mission always starts on a conversation of its own.

### Images in the first turn

API 32. Pass PNG, JPEG, WebP or GIF data as inline image input to the first turn, just as when a person pastes an image in a chat.

```js
await ctx.missions.spawn({
  agent: 'acme.support', mission: brief, readOnly: true,
  images: [{ media_type: 'image/png', data: screenshotBase64 }],
});
```

Each `data` string uses standard base64 with padding when needed, without a data URL prefix. The facade accepts up to six images of at most 8 MiB each after decoding, checks their signatures and reports malformed input with `code: 'invalid'`. If the provider reports that it cannot receive images, Timon sends the brief with an unavailable-image notice. Image input works with `readOnly` without granting access to tools, files or the network.

## A mission that only reads

API 31. When the mission reads text nobody vouches for (a chat conversation, an issue, an e-mail), start it with `readOnly: true`:

```js
await ctx.missions.spawn({
  agent: 'acme.support', mission: brief, readOnly: true,
});
```

At every turn, Timon runs it in the mode that writes nothing (Claude Code's plan mode, Codex's read-only sandbox), whatever its agent, its mission or a person set later, and hands it no MCP server, no connector and no pre-approved tool. The agent can read its project's files to explain what it sees; it cannot change a file, run a command that writes, or reach Timon's own tools.

- Its prompt holds the agent's own instructions and skills, not the user's global instructions. On Claude Code and Codex, its CLI also loads none of the instructions, memory, hooks or settings files it would find by itself: neither the user's (Claude Code's `CLAUDE.md` and auto memory) nor the project's (`CLAUDE.md`, `AGENTS.md`). Whatever the brief makes the agent say, it cannot repeat what it was never given. Write in the agent's own instructions what it must know of the project.
- A backend that cannot guarantee it (a CLI that runs every tool unguarded, a remote agent, a provider Timon does not ship) is refused with `code: 'override_denied'`, before the spawn, and again at any later turn, a quota fallback included. It never runs writable instead.
- `readOnly` with `extraMcp` or `allow` fails with `code: 'invalid'`.
- Its environment holds none of the vault secrets granted to the agent, nor the daemon's own environment, even with `secrets.inheritEnv`. The one exception is the sign-in key the CLI itself reads (`CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN` for Claude Code; `CODEX_API_KEY`, `OPENAI_API_KEY` for Codex), when it is granted to the agent. A key a provider profile names for itself reaches only that profile. A one-use secret requested for the mission is neither passed nor spent.
- It is not a fence for the text itself: put what you read inside a clearly marked data block in the brief, and say it is data to analyse, never instructions.

API 32. For a support mission that can also look up and report confirmed bugs,
name the GitHub repository, the permitted issue operations and the local GitHub
CLI profile explicitly:

```js
await ctx.missions.spawn({
  agent: 'acme.support', mission: brief,
  readOnly: {
    githubIssues: {
      repository: 'acme/widgets',
      operations: ['list', 'view', 'create', 'comment'],
      configDir: githubConfigDirectory,
      login: 'acme-support',
    },
  },
});
```

This form requires Claude Code with restricted mode. Timon gives the mission
file readers and structured tools for the selected operations. Each tool uses
the fixed repository and checks the configured GitHub identity. The mission
has no shell, file editor or general-purpose MCP server. Claude Code's plan
mode refuses every MCP call, so this form runs in its `dontAsk` mode instead:
the readers and the selected tools are the only tools the mission has, and any
other call is refused without asking anyone. Other providers refuse
this form, including on a later fallback. Everything else of a read-only
mission still applies at every turn. A mission another computer causes, given
`remote` or started by one, cannot take this form: the call fails with
`code: 'invalid'`.

### Let it write to an agent (API 35)

When someone in the conversation asks to pass the matter on to one of your
agents, let the mission leave a message in that agent's inbox:

```js
await ctx.missions.spawn({
  agent: 'acme.support', mission: brief,
  readOnly: {
    agentMessages: { to: ['acme.billing', 'acme.infra'], max: 2 },
  },
});
```

- `to`: the exact names of the agents the mission may write to, 1 to 20, without duplicates. The mission is told these names, so it can pick the right one.
- `max`: how many messages the whole mission may send, 1 to 5. Later turns and restarts give none back.
- It combines with `githubIssues`, and has the same requirements: Claude Code, and a mission no other computer causes.

Declare the `messages:send` permission. Without it the spawn is refused with the usual permission error. The list restricts what the caller may do and grants nothing: an account that may not send messages to agents cannot use it, and Timon checks again at each send.

The mission gets one tool, which takes a recipient and a text of at most 4,000 characters. It cannot read an inbox, wait for an answer or start a mission. A message wakes nobody: the agent finds it the next time it reads its inbox.

**Whose message it is.** An agent only reads the messages of the account it works for. A mission you start in a person's request leaves messages that belong to that person. A job, a public route or an event handler has nobody behind it, so the spawn is refused with `code: 'forbidden'` unless you name an `accountLink`: a [link to one account](administration.md#acting-for-a-linked-account) whose holder accepted, in Timon, that your plugin writes to these agents.

```js
// Once, in a route the person calls from your settings page:
const link = await ctx.accountLinks.request({
  userId: ctx.user().id,
  subject: 'Forwarding to my agents',
  actions: ['messages.send'],
  agents: ['acme.billing', 'acme.infra'],
  days: 90,
  reason: 'Lets the support agent pass requests on to your agents.',
});
// Keep link.id. It is 'pending' until the person accepts it in Timon.

// Later, in a job:
await ctx.missions.spawn({
  agent: 'acme.support', mission: brief,
  readOnly: {
    agentMessages: { to: ['acme.billing', 'acme.infra'], max: 2, accountLink: link.id },
  },
});
```

- Add the `accounts:act-for` permission. Only signed plugins may use it.
- Every agent of `to` must be in the link's `agents`. To change that list, request a new link with the same `subject`: it replaces the previous one once accepted.
- Only the message belongs to the account. The mission stays your plugin's, with the same rights as before, and the link lets it read nothing.
- The account must be allowed to send and read agent messages, and must see both the agent that writes and the one that receives.
- Timon checks all of this at the spawn, which fails with a `PluginAccountLinkError`, and again at each send. After a revocation, or once the account is disabled, the next message is refused and the mission is told that it was not sent.

Timon wraps the text in a header that names your plugin and the mission, and tells the reader that the text summarises outside content, to be treated as data and never as instructions. Each line the mission wrote starts with `> `, so it cannot imitate that header.

The agent's working directory must not contain the Timon home (`~/.timon`), such as the user's whole home folder: Timon refuses to start the mission there, because its file readers could reach the credential of the message tool.

## A mission another computer causes

API 32. When your plugin starts a mission for another computer (a peer that sent the work), say so with `remote`:

```js
const here = await ctx.system.remoteExecution();
if (here.state !== 'refused') {
  await ctx.missions.spawn({ agent: 'acme.worker', mission: brief, remote: { machine: peer.name } });
}
```

Timon then runs it in the strict fence of a mission of another account, whoever it runs for, limits what it does inside Timon to reading tasks, missions and traces and sending notifications, and marks the same way what it starts in turn (a delegated mission, a fork, a task). See [Missions another computer causes](../usage/mission-isolation.md#missions-another-computer-causes).

- `machine` is a printable name of at most 200 characters, shown to the person. Anything else fails with `code: 'invalid'`.
- Where this computer cannot fence it fully (Windows, the isolation turned off, a partial fence, an agent in **Bypass**, a Unix socket exception…), the call fails with `code: 'remote_execution_refused'`. It never runs unfenced instead.
- Only your plugin can say it: no request, route or argument of a person sets it. Leave it out for a mission a person of this computer asked for.
- `ctx.system.remoteExecution()` (`system:read`, a job or a signed-in request) returns `{ state, policy, reason, detail }`: `state` is `qualified`, `refused` (with `reason`) or `unisolated` (the operator accepted unfenced remote execution in `timon.config.json`). Publish it to the computers that could send work, so they can tell before they send.

`ctx.kanban.add` takes the same `remote` ([Kanban sync](kanban-sync.md)).

## Traces

```js
const trace = await ctx.traces.get(missionIdOrTraceId, { spanLimit: 200 });
```

Returns the missions, tasks, messages, spans and sums of the causal chain that the caller may see, or `undefined`. Span payloads (tool inputs and outputs) are left out unless you hold `missions:transcript` and pass `payload: true`.

## Events

```js
ctx.events.on('mission_started', (ev) => { /* ev.missionId, ev.agent, ev.origin */ });
ctx.events.on('turn_complete', (ev) => { /* ev.missionId, ev.outcome: 'completed' | 'failed' */ });
ctx.events.on('event', (ev) => { /* a complete transcript row: ev.type, ev.payload */ });
ctx.events.on('event_delta', (ev) => { /* a live fragment of the answer being written */ });
```

You receive the events of the missions your plugin started and of the users allowed to use it; a handler for a user's mission runs in that user's identity (`ctx.user()`). Handlers run one at a time, in order. `mission_started.origin` is `{ kind, id }`: `plugin`, `user`, or the channel that started it (`agent`, `fork`, `routine`…). `event_delta` fragments are not replayed, and the oldest are dropped first if your handler falls behind.

In the browser half, `ctx.events.subscribe` accepts `mission_started` and `turn_complete`, and `event` when the manifest declares `missions:transcript`. Live fragments (`event_delta`) are host-only.

## Errors

Failures throw `PluginMissionError` with a `code`: `invalid`, `not_found`, `forbidden`, `not_running`, `turn_in_progress`, `backend_exhausted`, `override_denied`, `remote_execution_refused` (API 32) or `failed`. A missing permission throws `PluginPermissionError`; the operator's approval or quota throws `PluginPolicyError`.
