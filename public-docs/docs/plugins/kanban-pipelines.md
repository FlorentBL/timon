---
title: Kanban pipelines
sidebar_position: 13.86
---

A [Kanban pipeline](../usage/kanban.md#custom-pipelines) says which steps follow a task: code, review, merge, doc, the GitHub steps of a pull request. Your plugin can read and manage the pipelines it owns, list the approvals waiting on a chain, follow both through events, and add its own steps and proofs, all through the SDK. Requires `apiVersion: 37`.

```json
"timon": {
  "id": "acme-notes",
  "apiVersion": 37,
  "permissions": ["kanban-pipelines:read", "kanban-pipelines:write", "kanban-pipelines:extend", "approvals:read", "events:subscribe"]
}
```

| Permission | Opens |
| --- | --- |
| `kanban-pipelines:read` | `ctx.kanban.pipelines.list` and `get`; the `kanban_pipeline_*` events |
| `kanban-pipelines:write` | **Sensitive.** `create`, `update`, `duplicate`, `delete` (and everything `read` opens) |
| `kanban-pipelines:extend` | **Sensitive.** `registerStepKind`, `registerProof` |
| `approvals:read` | `ctx.approvals.list`; the `approval_pending` and `approval_resolved` events |

None of them is implied by the `pipelines:*` permissions of the deprecated [`ctx.pipelines`](automations.md#pipelines), and none implies them: `ctx.pipelines` manages the legacy pipeline templates, which Kanban pipelines replace.

## Read and write your pipelines

```js
const pipelines = await ctx.kanban.pipelines.list()        // the built-ins, then yours
const mine = await ctx.kanban.pipelines.create({
  name: 'Release flow',
  steps: [
    { id: 'code', kind: 'code', role: 'code', on: { pass: 'review' } },
    {
      id: 'review', kind: 'review', role: 'review', terminal: true, on: { fail: 'code' },
      output: { verdict: { type: 'enum', values: ['pass', 'changes_requested'] } },
      proof: [{ id: 'review_verdict', field: 'verdict', equals: 'pass' }],
    },
  ],
})
await ctx.kanban.pipelines.update(mine.id, { name: 'Release', version: mine.version })
```

- A pipeline your plugin creates belongs to it (owner `plugin:<id>`, `mine: true`), in a job as in a person's request. Your plugin reads the built-ins and its own pipelines, and changes only its own: a person's pipeline, or another plugin's, answers as one that does not exist.
- `update` takes the `version` it was made from: a newer stored one is a `conflict`, never a silent overwrite. `duplicate` copies a built-in or one of yours into a new pipeline of yours.
- In a person's request, writing also needs their account to hold **Create, update and delete Kanban pipelines** (`kanban-pipelines:manage`). A job writes as the plugin.
- A plugin never chooses a step's model: a definition that sets `backend`, `model`, `fallbackBackend` or `fallbackModel` is refused (`denied`). A person sets them in the editor.
- The definitions are checked as the REST routes check them. A refusal is a `PluginKanbanPipelineError` with a `code` (`invalid`, `not_found`, `forbidden`, `conflict`, `denied`) and `issues`: each names its field by path (`steps.1.proof.0.field`) and its step by id, never the value you sent.

### Steps from the step library

A `code`, `review`, `merge` or `doc` step can name a [step template](../usage/kanban.md#the-step-library) instead of spelling itself out: `template` is `<id>@<version>` (an id alone takes the latest version, which saving writes down).

```js
await ctx.kanban.pipelines.create({
  name: 'Reviewed twice',
  steps: [
    { id: 'code', kind: 'code', template: 'code', on: { pass: 'review' } },
    { id: 'review', kind: 'review', template: 'review@1', on: { pass: 'merge', fail: 'code' } },
    { id: 'merge', kind: 'merge', template: 'merge@1', terminal: true },
  ],
})
```

- **What saving fills.** The template gives the step its kind (a `kind` you send must be the template's), runner, instructions, contract and proofs. The step keeps its place in the graph (`on`, `maxIterations`, `maxVisits`, `terminal`) and may add output fields and proofs, never change the template's. A plugin still sets no model, from a template or otherwise.
- **Which templates.** A pipeline uses the templates its owner sees. Your plugin owns its pipelines and writes no template, so they use the built-in templates (`code`, `review`, `merge`, `doc`, version 1): a person's template answers as one that does not exist (`invalid`, on `steps.<i>.template`).
- **What you read back.** Every step of the built-in pipelines names its built-in template (`code@1`…). A step made from a template a person wrote also carries `capabilities`: what it does to the chain's branch (`writes_worktree`, `merges_branch`, `opens_pr`, `none`), which the graph checks read. The store sets them; send them back as read or leave them out, since any other value is refused. A step written inline, or made from a built-in template, has none.
- **When a template goes.** A chain keeps the steps it resolved when it started. A pipeline whose template its owner no longer sees is unavailable at launch, and a task already created with it is blocked at its first start.

## Add a step of your own

`registerStepKind` adds a step that the daemon runs once per job, with no agent. Its name in a pipeline is `<plugin-id>:<id>`.

```js
ctx.kanban.pipelines.registerStepKind({
  id: 'post_summary',
  label: 'Post a summary',
  scope: 'job',
  configFields: { title: { type: 'text', label: 'Title of the report' } },
  outputFields: { parts: { type: 'number' } },
  proofs: [{ id: 'at_least', field: 'parts' }],
  async run(step, job) {
    ctx.notify.report(String(step.config.title), job.parts.map((p) => `- ${p.title}`).join('\n'))
    return { outcome: 'pass', output: { parts: job.parts.length } }
  },
})
```

- **Fields.** `configFields` (what the step is set with) and `outputFields` (what it hands over) use the closed vocabulary of the pipelines: `text`, `markdown`, `enum` (with `values`), `list`, `boolean`, `number`, `git_sha`, `url`, `file_list`, `link_list`. There is no free schema: the editor draws the settings itself, never from your markup, and the daemon checks them when the pipeline is saved.
- **In the editor.** The kind is listed by its `label` in the **+** after the part stack, under **From plugins**. A pipeline ends its job either on the GitHub steps or on plugin steps, not both.
- **When it runs.** Once every part of the job is complete, as a task depending on all of them would see it: each chain at its terminal step, approvals given. A job is the code tasks a plan created together for one account and one project, or a single code task. The plugin steps then run one after the other, in the order the pipeline writes them, each once. They hold the tasks that depend on the job from outside it, never a later part of the job itself.
- **What it receives.** `step.config`, the settings; `step.signal`, aborted when time is up; `job`: its id, project, pipeline, its parts (task id and title) and what the earlier plugin steps handed over. The step runs inside the identity of the job's owner when that account may use your plugin, otherwise as your plugin's job.
- **How it ends.** The step passes when `run` answers `{ outcome: 'pass' }`, its `output` meets `outputFields`, and every proof on the step holds. Anything else fails it: `fail`, an output off its fields, a proof that does not hold, a throw, or a run longer than `timeoutMs` (60 seconds by default, 10 minutes at most). The deadline holds on the outcome: an answer that comes after it is a timeout, and what it carried is discarded. Your plugin runs in the daemon's process: code that never yields is interrupted at the deadline up to the first `await` of `run`, but not after it. A plugin that blocks the daemon's thread blocks the daemon; the deadline cannot interrupt it, so keep long work asynchronous and watch `step.signal`. A failed step holds the job's dependents, and the job's pilot and owner are told. Running one of the job's parts again runs its plugin steps again once it is complete. What your `run` or a proof throws, its message and its name alike, is never repeated in a log or a notice: the log names a fixed code, your plugin, the kind and the step.
- **Remote writes.** A kind that writes on a remote system (pushes, opens a merge request) declares `writesRemote: true`. Only a person allows that, as for the GitHub `open_pr` step: the editor asks them when they save a pipeline that adds or changes such a step, and the daemon records who allowed which steps. Your plugin cannot: `create`, `update` or `duplicate` through `ctx.kanban.pipelines` is refused (`denied`) when it would add or change a remote-writing step, in a request too. A step no person allowed fails instead of writing.

## Add a proof

`registerProof` adds a check on one output field of a plugin step, named `<plugin-id>:<id>`:

```js
ctx.kanban.pipelines.registerProof({
  id: 'at_least',
  label: 'At least',
  fieldType: 'number',
  settingsFields: { min: { type: 'number', required: false } },
  check: (value, settings) => typeof value === 'number' && value >= (settings.min ?? 1),
})
```

A step names it as `{ id: 'acme-notes:at_least', field: 'parts', settings: { min: 2 } }`, on a plugin step only, reading a field of `fieldType`. `check` should be pure and quick: it is bounded by `timeoutMs` (2 seconds by default, 10 at most), and a throw or a timeout means the proof does not hold.

## When your plugin goes away

Your step kinds and proofs live as long as your plugin is loaded. When it is disabled, removed, or no longer registers one of them:

- a pipeline that names them can no longer be saved until a plugin provides them again;
- a pipeline saved before keeps them, and the editor says no plugin provides the step now;
- a job that reaches such a step waits (`plugin_missing`), and its pilot and owner are told. It never runs a built-in step in its place. The step runs as soon as your plugin provides it again. A proof that goes away while the run is in flight makes the step wait the same way, with what the run handed over kept: once the proof is back, only the proofs are checked, and `run` is not called again.

When a chain starts, its copy of the pipeline records which plugin, at which version, provides each step kind and proof (`plugins` on the pipeline). A kind another plugin registers under the same name is not taken for yours.

## Approvals

A step can wait for a person's approval (**Approved by you**). `ctx.approvals.list()` gives the approvals waiting on the chains the caller reads: in a person's request, the tasks that account sees; in a job, the chains your plugin owns and, with `kanban:read:project`, those of the projects the operator granted it. An approval carries its ids (`taskId`, `rootTaskId`, `missionId`), its `stepId`, `kind` (`step`, or `publish` for a pull request waiting before anything is pushed), `iteration` and `requestedAt`, never what the step handed over.

Deciding stays a person's gesture: the host half has no `resolve`. A browser half can call the app's session routes, `POST /api/kanban/approvals/<id>/approve` and `/request-changes` (with a `comment`), for the person signed in; the daemon refuses them from any token.

## Events

| Event | Needs | Carries |
| --- | --- | --- |
| `kanban_pipeline_created`, `kanban_pipeline_updated`, `kanban_pipeline_deleted` | `events:subscribe` + `kanban-pipelines:read` (or `:write`) | a pipeline your plugin owns, `origin` |
| `approval_pending`, `approval_resolved` | `events:subscribe` + `approvals:read` | the approval's ids, step and kind, `status` for a decision, `origin` |

`origin` says who acted: your plugin (`{ kind: 'plugin', id: ctx.id }`), a person who edited your pipeline or decided an approval (`user`), or the daemon that asked for an approval (`system`). An approval event reaches your plugin when it could read the chain's root task, inside the identity of that task's owner.

```js
ctx.events.on('approval_pending', async (ev) => {
  ctx.notify.report('An approval waits', `Step ${ev.stepId} of task ${ev.rootTaskId}`)
})
```

The template `examples/plugin-kanban-step` registers one step kind and one proof ([cookbook](examples.md#kanban-step)).
