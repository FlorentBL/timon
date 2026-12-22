
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginAccountLinkAction

> **PluginAccountLinkAction** = `"questions.resolve"` \| `"missions.send"` \| `"missions.kill"` \| `"missions.spawn"` \| `"kanban.add"` \| `"messages.send"`

What a link lets the plugin do for its account. Nothing else is reachable
through a link: no read, no edit, no deletion, no administration.

- `questions.resolve` — answer a question (`question`, `kanban_plan`) one
  of the account's own missions waits on;
- `missions.send` / `missions.kill` — talk to, or stop, one of the
  account's own missions;
- `missions.spawn` — start a mission owned by the account;
- `kanban.add` — open a task owned by the account;
- `messages.send` (API 35) — let a read-only mission leave messages, owned
  by the account, in the inbox of the link's `agents` and of no other. It
  has no method in `PluginAccountActions`: only a spawn names it
  (`readOnly: { agentMessages: { accountLink } }`).
