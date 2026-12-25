---
title: Kanban
sidebar_position: 4
---

## Give work a durable brief

A Kanban task carries a title, detailed description, assignee, type and priority. Add dependencies when one result must exist before another task starts. A task that depends on a `code` task of the default pipeline waits for that task's review **and** merge, not just for the code to be written. If that code task never gets a merge (no changes to review, no reviewer, or a branch you merged by hand), the dependent task waits indefinitely: remove the dependency to release it. Schedule work only after checking the intended date and timezone.

The board uses four statuses:

| Status | Meaning |
| --- | --- |
| `PENDING` | Waiting for dispatch, scheduling or dependencies |
| `IN_PROGRESS` | Work is being executed |
| `DONE` | A result has been recorded |
| `BLOCKED` | A reason prevents completion or continuation |

A task stored with any other status (left by an older version, for example `CANCELLED`) is listed in the **Done** column; the stored value is not changed.

A task runs one mission at a time. Setting a running task back to Pending is refused while its mission is still running: stop the mission first, then set the task back to Pending. A Pending task whose previous mission is still in the middle of a turn, or whose worktree another mission is working in, waits for that turn to end before it starts again.

`PENDING` used to be called `TODO`. The old name is still accepted on input
(API, CLI, MCP) as a **deprecated** alias, and is never returned in a response.
Update your scripts: the board's idea column is named "TO DO", and only the
status was renamed.

Filter the board with **Project**, **Agent** and **Search** at the top of the page.
Search matches a task's id, title, agent and description (an idea's number and
text in the TO DO column). The filters combine: choosing a project narrows the agent list to that project's agents. A
task belongs to the project it was created for (`--project`), otherwise to its
agent's project. The TO DO column follows the project and the search; the Done column counts and
loads only the matching tasks. The
browser remembers your filters; **Reset filters** shows the whole board again.

The **Task queue** widget in the cockpit and side rails lists only `PENDING`
and `IN_PROGRESS` Kanban tasks, never standalone conversations. Its project
filter follows the same rule as the board; in a chat, it follows the chat's
project. Counts include every matching task, even when the widget limits the
cards shown. A running task opens its linked mission in the runner's chat;
a task without a linked mission opens the runner's chat.

### Needs you

While a chain is stopped until a person answers, the board shows one more
column, **Needs you**, before the status columns (first on a narrow screen). It
holds the [person's steps](#a-persons-step) waiting for an answer and the tasks
waiting for [an approval](#wait-for-your-approval). Such a task leaves its
status column, so it is never shown twice; its status does not change. The
column disappears once nothing waits. Nothing is dragged into it or out of it:
only an answer moves a card.

Each card is named after the job, not after the step's own task, and gives the
step it is stopped at, who it waits for and the deadline. **Answer** is there
when you may answer; a card waiting for someone else has none. The board's
filters never hide what waits for you.

### Read a card

Each card opens with the agent that runs the task: its avatar, its name and the
role written on its sheet. A dot on the avatar and a running time mark a task in
progress. On the right, the model chip shows the logo and name of the model the
task runs on; a pending or blocked task lets you change it from there. Under the
task's id and title come the tags of the TO DO idea it carries out, then
**Scheduled** with the date and time when the task waits for one. The last line
says how many unfinished tasks it **waits on** and how many it **unblocks**
(click either to list them), how many files are attached, and its priority, from
P1 to P5 (P4 and P5 stand out). The Done column shows the latest tasks first;
**N more tasks** loads the next ones.

A blocked card also says **Blocked for** how long the task has been stuck, for
example `Blocked for 1d 4h`. Durations keep their two largest units, with no
space between a number and its unit: `42m`, `3h`, `1h 5m`, `7d 1h`. The task
form's summary shows **Created** and **Status change**, each as a date and a
time (when the task was created, and when it switched to its current status),
then **Time in status**, how long it has had that status. A task from before
Timon recorded this shows the time of its last edit as the status change; the
value is exact from the first status change after the upgrade.

A card never shows a long block reason in full: it keeps three lines, and
**Show more** unfolds it in place, with its own scroll when it is very long.
The task form always gives the whole text.

Creating a task can lead to execution by the dispatcher. The following creates real work for an existing agent:

```bash
timon task create --title "Improve installation instructions" --type code --agent project.coder --description "Update the README and verify each documented command." --pipeline full
timon task list --status PENDING
```

## Create or edit a task

**New task** on the board, on the Agents page or in the agents grid opens the
task form; clicking a task on the board opens the same form to change it. The
title sits at the top, the rest is split in five tabs, and a number next to a
tab tells what it already holds:

- **General**: the type, the priority (5 urgent to 1 someday), the description,
  the attached files and the TO DO idea the task carries out (its number: the
  idea closes by itself when the task's work lands). The description accepts
  Markdown: **Preview** shows it as the agent's brief will read. When an
  existing task is blocked or closed, its **Blocked reason** (with **Copy** and
  **Show more** for long errors, plus any interruption cause) and its
  **Report** appear here as well.
- **Execution**: the agent, chosen from cards with its picture and role; the
  model, with its logo (**Project role** shows the model the task inherits);
  the backend that goes with it; the permission mode, among those that backend
  can run ([Auto](agents.md) only where its CLI has a judge); the fallback if the quota
  runs out, or **Never switch on its own**; and for a `code` task, the
  [pipeline](#choose-the-pipeline), a built-in or one of yours (set at creation
  only).
- **Dependencies**: the tasks that must be done before this one starts, with a
  filter and their status.
- **Capabilities**: extra skills, MCP servers and tools for this task only.
  Select a connector by name to add it to the servers requested by the project
  role. The task uses the server ID, so renaming it keeps the selection.
  [Account connector restrictions](agents.md#skills-and-tools) apply from the first turn.
  If an older task saved a display name instead of an ID, remove that selection
  and select the connector again.
- **Schedule**: a start date, and **Clear** to remove it.

On a wide screen a summary on the right repeats the agent, model, type,
priority, dependencies, start and status. The arrow keys move between tabs,
Escape closes the form.

To remove a task's own fallback, choose **Series or global setting** in the
fallback picker. To remove its permission override, choose **Project role or
agent**: the task then runs in its project role's mode, or in the agent's when
the role sets none ([Which permission mode wins](agents.md#which-permission-mode-wins)).
Save the form to restore those inherited settings. If **Never switch
on its own** was selected, uncheck it to restore inheritance.

Creating, changing, deleting a task, and promoting a TO DO idea into one, need
the right to change Kanban tasks: an account that may only read the Kanban sees
the board but cannot change it. The same right covers closing another task,
marking a task merged, creating, detaching or deleting its worktree, and
creating, changing, deleting or running a legacy pipeline template (the
**Pipelines (legacy)** page). An agent can always close the task it is running,
done or blocked, with its merge commit. Kanban pipelines, which replace those
templates, have a right of their own ([Who can see and change a
pipeline](#who-can-see-and-change-a-pipeline)).

With several accounts, a legacy pipeline template belongs to the account that
created it: others do not see it. Its runs, and the tasks they open, belong to
the account that started them. The built-in `feature-flow` template is shared:
every account can run it, only a superadmin can change or delete it. An agent
running a template must be allowed to delegate to the agent of every step, as
for a task it creates.

## Attach files to a task

A task can carry the files its work depends on: a mockup, a screenshot, a
specification. Accepted types are images (PNG, JPEG, GIF, WebP) and current
documents (PDF, plain text, Markdown, CSV, JSON, YAML, Word, Excel, PowerPoint,
OpenDocument, RTF). Source and configuration files (XML, TOML, INI, CSS,
JavaScript, TypeScript, Python) are accepted as plain text: they are only ever
downloaded, never run nor displayed as a page. SVG, HTML, shell scripts,
archives and programs are refused. A file can
weigh up to 15 MB, and a task holds up to 20 files (100 MB in total).

- **The agent reads them.** When the task starts, its agent is told where each
  file is on this machine and opens it with its own tools, images included.
  The automatic reviews and repair iterations of the same work receive the
  original task's files too. Under [mission isolation](mission-isolation.md),
  the mission that runs the task reads these files, read-only, and no other
  task's.
- **They live as long as the task.** Deleting the task deletes its files.
- **Who can use them.** Attaching or removing a file needs the right to change
  Kanban tasks; seeing them needs the right to read the Kanban. Nobody sees the
  files of a task they cannot see.
- An agent that runs on another machine (a remote provider) cannot open files on
  this one: a task with attachments assigned to it is blocked with that reason.
  Assign it to a local agent, or remove the files.

In the task form, drop files on the **Attachments** area or choose them. Images
show as thumbnails (click one to see it large), documents with their name and
size. Files added to a new task are sent once it is created; on an existing
task they are sent at once. A file of a refused type, too large, or over the
task's limit is named with the reason and never sent.

Agents see the list of a task's files with `kanban_get` (`timon task get`).

## Let an agent plan the work

### Which agent and model run a task

A task runs on the agent it is assigned to when that agent exists in the task's project and is not an orchestrator (the main agent, `<project>.main`, the agent that created the task) nor the holder of another role. Otherwise Timon sends it to the project agent that holds the role for its type (`code` to the coder, `review` to the reviewer, and so on), or creates `<project>.<role>` when nobody holds it. A task started by a routine is the exception: when it names an orchestrator of its project (a nightly routine of the project's main agent, for example), that orchestrator runs it, even when the role is pinned to another agent.

An agent Timon creates this way works in the project's registered folder, whatever the task type and whichever agent the task names: a lead that belongs to no project can hand a task to a project by naming itself, and the project's code tasks still get a worktree, a review and a merge. When the project has no registered folder and the named agent does not belong to it, Timon cannot create the role agent: the task is blocked with that reason, and `kanban_add` warns about it when you create the task. Register the project's folder, or assign one of its agents, then retry the task.

When you specify a project with a registered folder for a `code` or `merge` task, choose an agent whose working directory is in that project's repository. For a `code` task in a project without Git, choose an agent in the project's folder. Timon rejects a mismatched assignment even when the project has a pinned role. A queued task whose worktree belongs to another repository is blocked before it starts.

For `research` tasks, Timon uses the project's **Research** role. If Timon creates the agent, it names it `<project>.researcher`. Agents with the older `researcher` role ID are still eligible and receive the **Research** directives unless you defined a custom role with that ID.

An agent pinned to the role for the project (`timon project set-role <project> <type> <agent>`) comes first: it runs every task of that type, whichever agent the task names. When a task runs under another agent than the one it names, its card shows the agent that runs it, its picture and its model, with **assigned to** and the agent the task names underneath; hover it for the reason (role pinned for the project, agent of another project or holding another role, orchestrator). A task still waiting already shows the agent it will be handed to, and the task form says **Will be run by** under the agent field. Once the task has run, the card shows the agent and the model its mission really used, and its **mission** link opens that agent's chat. The other places that list tasks say the same: the **Tasks** widget, each box of the series graph and the linked tasks of a TO DO idea name the agent that runs the task and its model, with the same reason on hover. Creating such a task still works: `kanban_add` and `timon task create` answer with a warning naming the agent that will run it. The daemon log says it too, for example `task … → mission … (acme.coder) (resolved from acme.builder-ui: the coder role is pinned to acme.coder in roles.json)`.

When a task runs under another agent than the one it names, its extra tools, MCP servers and skills are checked again against the agent that runs it, whoever created the task. If they would give that agent more than it holds, the task is blocked with that reason: remove the extras, or grant them to that agent, then retry the task. Just before a task starts, Timon also checks that the agent running it does not belong to another project; an agent with no project, such as the main agent, passes.

A task created with `strict_agent: true` (the `kanban_add` field, `timon task create --strict-agent`, `POST /api/tasks`, `strictAgent` in the plugin SDK, or `strict_agent` on the task action of a [trigger or incoming webhook](triggers.md#strict-agent)), and every task a plugin creates from a background job, runs on the agent it names or not at all. Timon does not hand it to the role's holder nor create an agent for it: when the named agent does not exist, belongs to another project, is the task's creator (an orchestrator of the project may name itself) or holds another role, the task is blocked until you assign it to an agent of the project. Its review, merge, doc and further coding rounds keep the rule and only go to agents the project already has; a review nobody can run is blocked the same way, and the doc is skipped when the project has no librarian of its own. When its backend runs out of quota, it only moves to a fallback set on the task or on its series.

An agent Timon creates this way runs on the backend and model of the orchestrator that created the task, so a mission on Codex gets Codex agents. Without that information it is a Claude agent. A task created by an orchestrator that is not on Claude, with no backend or model of its own, takes the orchestrator's backend and model, unless the series, the project's role, or the agent itself sets one. An account that may not choose a backend itself (no privileged-config permission) never gets one this way: its tasks run on the agent's own backend. The same account cannot name such a backend as a task's fallback or in a series' models and fallbacks either: only a backend that asks you before each tool use, or a remote one, is accepted there, and `none` (no fallback) always is.

On Windows, Timon accepts both `D:\Vault` and `d:/Vault` as spellings of the same project folder when you assign an agent to a project role.

The model a task runs on is read, in this order: the task's own backend and model (`timon task create --backend --model`), then the choice made for its **bloc** in the planner (`timon series role set --group`), then the choice made for the whole series (`timon series role set`), then, for a step of a [custom pipeline](#custom-pipelines), the step's own models, then the project's role (`timon project set-role`), then the agent's own configuration. Each level fills only what the level above left empty: a group that sets a model but no backend keeps the series' backend. The series and group choices live with the series and never change the project's roles. The agent's own model only goes with the agent's own backend: a task sent to another backend without a model (`--backend codex` on an agent set to Claude Opus) runs on that backend's default model.

From the board, the task's own model is one picker: in the task form, under **Execution**, and on the model chip of a card. On a card, clicking the chip of a Pending or Blocked task opens the picker and saves your choice at once; the chip of a running or finished task only shows its model and settings. Pick a model to set both the backend and the model, or choose **Project role** to clear the task's own choice and let the levels above decide.

You do not have to create tasks one by one. Ask the agent you are talking to to plan a job on the Kanban: it opens the planner card in the chat, cut into **blocs**. A bloc is a set of tasks that leave together, to the same place and with the same models. The agent proposes the blocs, says in one line why it cut each one that way, and proposes where each goes; you decide.

Each bloc is one card, in two parts one above the other. On top, its name, the agent's reason (or what is missing) and its tasks, each with its description. Below, one row: the **Pipeline** menu, the main choice, then the crew, and at the far right a **Customise** button for its two settings, the models and the integration. The crew is the avatars of the agents that will run the bloc's pipeline in this project, in the order of its steps (a person's step shows the person, a bloc sent to a new mission its pilot); hover or focus one for its name, its steps and the model each runs with, and when several agents share a step the least busy takes it (a step run by an agent type whose role has a pinned agent shows that agent only). An agent whose model or fallback you changed for this series wears an accent ring. The **Pipeline** menu opens a list in three groups:

- **A pipeline, on the Kanban**: every [pipeline](#custom-pipelines) your account can use. One that cannot run in this project is listed disabled, with the reason.
- **Without a pipeline, in sequence**: **In this mission** (the agent you are talking to does the work itself) or **In a new mission** (a fresh mission takes the bloc).
- **Not launched this round**: **Not ready, we talk again**.

When the agent proposes no destination, the bloc starts on the project's [default pipeline](#a-projects-default-pipeline), with the line **The project's default pipeline** under its menu; with none, or one that cannot be used, on your [default plan](agent-tools.md#default-plan-and-skipping-the-dialog), else on the `full` pipeline. A default that cannot be used is named at the top of the card, with why. When it proposes a pipeline your account does not have, the bloc says so under its menu (**The pilot proposed the pipeline “…”, which was not found**) and names what it follows instead. A pipeline you have is kept as proposed, even when one of its step models cannot be used right now: Launch then says why, instead of the card picking another pipeline for you.

A bloc done in this mission, or not launched this round, shows only its **Pipeline** menu, with no crew, and one line saying what happens to it. A bloc that goes to a new mission keeps the **Customise** button, for the mission's model.

**Customise** opens one panel under the row, across the whole card, with two tabs: **Models** and **Integration**; the button then reads **Close**. Once you change a model, a fallback or the integration of the bloc for this series, the button reads **Customised** with a small dot, and its tooltip says what is changed; inside, the tab that holds the change carries the same dot. The panel opens on the tab that holds a change (**Integration** first when both do), otherwise on **Models**. A bloc that goes to a new mission has no tabs: its panel shows the mission's model only.

The **Models** tab has a column per role the pipeline's steps run on, with a **Model** row and a **Fallback** row, and your presets above them; a step run by a person has a column that says so instead. A bloc that goes to a new mission has a single column, the mission's model (its fallback is the one of the mission you are talking to). A change applies to that bloc only, and **Reset** puts the pipeline's models back.

The **Integration** tab, for a bloc on the Kanban of a job with a project, says how the bloc's work reaches the project, as its pipeline's [integration](#a-pipelines-integration) and the project's setting decide. It shows three choices as cards, each with one line saying what happens to the work, the pipeline's own marked **what the pipeline says**: **Directly in `main`**, **On a branch, merged into `main` at the end** (through a pull request in a project that lands through pull requests, or the pipeline's **Open a pull request** step), or **On a branch, kept**. It reads **None** for a pipeline that does not touch the repository. Hover the tab to see the branch by name. Each pipeline of the plan gets a branch of its own: the first is named after the job's title, a further one adds the pipeline's id (`feat/add-csv-export-careful`), and two blocs sent to the same pipeline share it (the tab says which bloc it is shared with). A later round of the series carries on with the branch its pipeline already has.

Pick another card to change the integration for this series only. When the work goes on a branch, the branch shows under the cards: **New**, a name you type after the project's prefix, or **Existing**, a branch the repository already has, each checked as you go (see [Choose the job's branch and where it ends](pull-requests.md#choose-the-jobs-branch-and-where-it-ends)). A pipeline that works on a branch cannot be sent directly to the target from here, and a pipeline whose **Open a pull request** step decides the end lets you change only the branch; both say so on the card they leave disabled. A change applies to the pipeline, so every bloc on that pipeline shows it; the tab says it is for this series only, and **Back to the pipeline's** undoes it. **Resolves its issues entirely** sits in the same tab when a pull request will be opened. The pipeline itself is not changed.

A bloc the agent thinks is not ready (a decision or an answer is missing) opens dimmed, set to **Not ready, we talk again**, with what is missing. Type your answer in the field under it: the agent reads it with the result. You can still send that bloc, or hold back one the agent proposed. The card does not move a task from one bloc to another: if a bloc is cut wrong, hold it back, say why in its field, and the agent comes back with other blocs.

Under the blocs, **Cancel** and **Launch** sit at the right. **Launch** sends the ready blocs only, with your message, and counts what leaves: the tasks sent to the Kanban and the missions opened, apart (**Launch 3 tasks and 1 mission**). A bloc the agent does in this mission is not counted; with only such blocs, the button reads **Start here**. It stays disabled while no bloc is ready.

The last thing on the card is the **Message to the pilot** field: it may qualify or contradict the choices above. To have the agent cut or rethink the blocs before anything leaves, write your message, or your answer under a bloc that is not ready, and click **Reply**, at the bottom right of the field: nothing is created and no round is counted; the agent reads your message and, for each bloc, what you picked and your note, then comes back with a new card. **Reply** works even when no bloc is ready. Until you launch, the card keeps what you chose and typed in this browser tab: a page reload, or the same plan asked again after its card expired, starts from there.

Once launched, the card becomes a receipt: what left and where, and what is still under discussion. It can no longer be changed. Once the blocs that waited are ready, the agent opens a new card in the same conversation: it joins the same series, says **Round 2** (3, and so on) and how many tasks earlier rounds launched. The task that finishes the job (its merge, or its pull request) is created by the round that leaves no bloc waiting, and waits for the tasks of every round. See [Tools Timon gives agents](agent-tools.md#kanban_plan).

### Reuse a set of models: presets

A preset is a named set of models, one per role (Orchestrator, New mission, Coder, Reviewer, Merger, Docs), that you save once and put back on the planner in one click. Presets belong to your account: you find them in every planner you open, on any device signed in with it.

The **Presets** bar sits in the **Models** tab of each bloc's **Customise** panel.

- **Save**: choose the models of a column, press the floppy disk icon next to its **Model** or **Fallback** heading, check the list of models it will keep and give it a name. A name already taken (upper or lower case alike) asks **Replace it?** before replacing that preset.
- **Apply**: click a preset, then choose **Primary** or **Fallback** to put its models on that column. The roles the preset does not set keep their current model, and so do the roles the form does not show for the chosen way of running the work and the orchestrator's primary model, which is the mission already running. A preset applies to the bloc it is applied in, and to no other.
- **Pipeline**: on the Kanban, a preset also keeps the [pipeline](#custom-pipelines) of the bloc it was saved in, and applying it sends the bloc to that pipeline again before setting its models. If that pipeline has been deleted since, the bloc falls back to `full` and the planner says so under the bar. A preset saved before presets kept a pipeline leaves the pipeline as it is.
- **Rename or delete**: the **…** button next to a preset.

A preset whose model is no longer offered, or whose account is no longer connected, still applies its other roles: the planner names the roles it skipped under the bar, with the reason when you hover them. You can keep up to 50 presets.

## Follow the queue by project

The **Tasks** widget lists the missions running and the tasks waiting. Inside an
agent's chat it shows only that agent's project. Elsewhere (the Agents page, the
cockpit) it shows every project; the selector at the top narrows it to one, and
the choice is remembered in your browser.

Each waiting task names the agent that will run it and the model it will run
on; clicking it opens that agent's chat, where its mission will appear.

## Share a project's board

With several accounts, each person sees their own cards and ideas. When the
plugin that serves your team shares projects
([Several accounts](multi-user.md#shared-projects)), a project's cards, ideas
and pipelines belong to the project instead: every member of the project sees
them, whoever created them, and what they may do depends on their role there.

| Role | On the project's cards, ideas and pipelines |
| --- | --- |
| Reader | Sees them; changes nothing |
| Contributor | Also creates, edits, closes and deletes them, starts and retries cards, promotes ideas, runs pipelines |
| Manager | Also records a merge or a review verdict |

A card or an idea keeps its author. One with no project stays private to its
author. Projects you are not a member of stay out of sight: their cards, ideas
and pipelines are not listed, and a refused action never names them.

A card runs where its agent works. Starting a card on an agent of another
project (creating it, retrying it, sending it back to the queue or handing it
to that agent) therefore needs the Contributor role on both projects: the
card's and the agent's.

## Keep ideas in TO DO

The TO DO column is an idea notebook: adding an idea does not schedule work.
Project TO DO and Kanban TO DO widgets show the same notebook. Changes made by
an agent, the CLI or another tab refresh these views automatically for ideas
owned by your signed-in account, including completion, promotion and deletion.
Ideas owned by other accounts do not trigger live updates in your views.

Each idea carries two tags, set when you create or edit it and shown with an
icon and a colour on the TO DO widgets and in the Kanban column:

- **Urgency**: critical, bug, minor issue or idea.
- **Progress**: to do, analyzed, partially done, to test or done.

An idea with no tag reads as *to do*. Ticking an idea and tagging it *done*
stay in step: one sets the other.

In the Kanban column an idea is a card like a task's: its author and project at
the top, its number in the corner, its tags, when it last changed and where it
lives outside Timon. The buttons at its foot tick it done, send it to the
project's orchestrator (who discusses it with you before filing a task) and
delete it; in a TO DO widget the same buttons show when you hover a line.

Open an idea to see its detail: the title, urgency, progress and project sit in
the header (urgency and progress are one chip each, click it to choose), the
description is on the left, and the links, linked tasks, outcome and dates are in
the column on the right. **Save** stays in view at the bottom. The detail and the
**Add** window open in the same frame as the task form: Escape or the cross
closes them.

### Files of an idea

An idea can carry files too: a tester's screenshot, a log, a specification. The
accepted types and limits are those of a task (15 MB per file, 20 files and
100 MB per idea).

- **In the idea's window**, the **Attachments** area works like a task's: drop
  files on it, choose them, or paste a screenshot anywhere in the window. Images
  show as thumbnails, documents with their name and size; open, download or
  remove each one. Files go at once on an existing idea and do not wait for
  **Save**; in the **New idea** window they are sent once the idea is added.
- **On the card**, a paperclip and a number tell how many files the idea holds,
  in the Kanban column and in the TO DO widgets.
- **Agents** list them with `project_todo_attachments_list`, which gives each
  file's path on this machine to open, attach one with
  `project_todo_attachments_add` (the path of a file on this machine) and remove
  one with `project_todo_attachments_remove`. A conversation can open them too:
  listing an idea copies its files into the mission's own attachments folder and
  answers the paths of the copies. A mission reaches the ideas of its own
  project. A mission with no project, or a conversation running a series, also
  reaches the other ideas you can see, if your account holds `kanban:read`; a
  mission that runs a task, or one it delegated or forked, never gets that
  exception by running a series. A mission holds at most 100 MB of these copies; they are removed with the mission's
  attachments, so a file you delete from the idea stays readable by a mission
  that already listed it until then. Under
  [mission isolation](mission-isolation.md), the mission that runs a task
  carrying the idea (its automatic reviews and repair iterations included) also
  reads the idea's own folder, read-only.
- **Promoting the idea** gives the task its own copy of the files: its agent is
  told where they are, like for any task attachment, and the task keeps them
  if the idea is deleted later.
- **They live as long as the idea.** Deleting the idea deletes its files.
- **Who can use them**: the same rights as a task's files, on the ideas you can
  see.
- The **Discord connector** attaches a tester's screenshots and logs to the
  ticket's idea.

### Give an idea an outcome

A tester's report (`TIM-0001 · …`) or suggestion (`SUG-0001 · …`) usually
deserves an answer. Outcomes come with the **TODO outcomes** plugin and are
off by default: turn on **Idea outcomes** in Settings → Plugins → TODO
outcomes. The idea's detail then shows an **Outcome** block with its own
**Save outcome** button.

Pick the idea's **outcome**: fixed, declined,
duplicate, needs info, in progress or planned. *Fixed*, *declined* and
*duplicate* also tick the idea done; the other three keep it open. Click the
active outcome again to clear it.

- **Public note**: a short message for the person who reported the item, up to
  500 characters. It is **public**: it leaves Timon with the outcome (for
  example, posted to the author by a trigger, in the chat or tracker the item
  came from). Keep anything private
  in the description, which never leaves.
- **Duplicate of**: shown for the *duplicate* outcome, the reference of the
  original item, such as `TIM-0007` or `SUG-0003`.

Each new outcome fires the `todo_resolved` event, which a trigger can forward
(see [Triggers](./triggers.md)). Saving the same outcome again, or only editing
the note, sends nothing — a notice appears in the block when you are about to
do this, so you know the author will not receive the update unless you also
change the outcome. Agents set the same fields with `project_todo_update`
(`resolution`, `public_note`, `duplicate_of`); while outcomes are off, Timon
refuses them.

Each idea shows its number (`#209`) and its author, in the TO DO widgets and in
the Kanban column. Agents use this number when
they report on an idea, and when they link a task to it (`todo_id`). To hide
either badge in a widget, edit the layout, open the widget's **Display options**
(the sliders button in its header) and untick **Idea number** or **Author**.
Each TO DO widget keeps its own choice.

To isolate bugs or ideas in a TO DO widget, press the type chips under its
title, to the right of Open / Done: each one shows the type's icon and how many
ideas of that type the current list holds (hover a chip to read its type), and
pressing several shows them together. With no chip pressed, every idea shows.
The Open and Done counts follow the selected types.

Promotion is the only notebook action that creates dispatchable work. The idea
becomes a `PENDING` task, created through the same path as `timon task create`.
It is neither deleted nor left open: it is marked promoted and keeps the id of
the task it produced. A second promotion is refused and names the existing task.

```bash
timon project-todo promote 42 --agent myproject.coder --type code
```

### Ideas close themselves

A task can carry the idea it implements: promotion links them, and an agent
links them with the `todo_id` field of `kanban_add` (or
`timon task create --todo 42`). The idea's detail dialog lists its linked
tasks. When the work lands, the idea is ticked done on its own:

| Linked task | What happens to the idea |
| --- | --- |
| `code` in the `full` pipeline | Done when its merge task is done, not before: the review can still send the code back |
| `code` in `code-self` | Done when the coder closes it with the merge SHA |
| `code` in `code-group` | Done when the group's final merge task is done |
| `chore` or `doc` | Done when the task is done |
| `research` | Tagged *analyzed*, left open |
| Any task in a [custom pipeline](#custom-pipelines) that merges | Done when its merge step is done, whatever step comes before the merge |
| Any task in a custom pipeline that merges nothing | Done when the terminal step passes, if the code the chain wrote is already in its base branch. Otherwise it stays open: mark the code task merged once you merge the branch (`timon task mark-merged`) |

When several tasks carry the same idea, it closes with the last one to land:
until then, each landing tags it *partial* and the work return counts the
chains landed (for example 1/7). A blocked sibling task keeps the idea open; a
`research` sibling does not. An idea already done is never reopened.

## Choose the pipeline

A `code` task follows a pipeline: the steps that come after it on their own.
Timon ships three, and you can write your own ([Custom
pipelines](#custom-pipelines)).

| Pipeline | In the editor | How integration works |
| --- | --- | --- |
| `full` | Code, review, merge, doc | Code proceeds through automatic review and merge stages |
| `code-self` | Code and self-merge | The coding agent integrates its own branch and supplies the merge SHA |
| `code-group` | Code in parts, one grouped merge | Coding tasks form a group integrated by a designated final merge task |

![Full pipeline: code, then review when the code has a diff, then merge on a pass verdict, then doc when an agent holds the librarian role. Changes requested return to another code round, three rounds at most, then the task is blocked. code-self and code-group have no automatic review.](/img/diagrams/kanban-pipeline.svg)

In the `full` pipeline, Timon creates at most one automatic review per coding round. If the reviewer requests changes, the next coding round gets its own review. See [How Timon works](how-timon-works.md#the-kanban-pipeline) for each stage.

If the third review still requests changes, Timon blocks the first coding task.
Retrying it or moving it back to **Pending** is refused because the first round
already has a review. If the work is good, merge its branch yourself, open that
first task and use **Mark as merged** with the merge commit: the task is done and
the tasks that depend on it start. Otherwise, create a new coding task with the
latest review feedback and point dependent tasks at the new task. The original
chain keeps its reports and reviews.

A project can also land its jobs through a pull request instead of a local merge: see [Land a job through a pull request](pull-requests.md).

Git coding tasks use dedicated worktrees. This isolates tracked files, not an external database or a running service. A completed code task can still require downstream integration in a full pipeline.

If a reviewer requests changes and the repair ends without a review, you can
move the original coding task back to **Pending** while review rounds remain.
When the coder finishes with changes, Timon starts the next review on the same
branch. The earlier verdict stays in the task history. If another review in
the chain is **Blocked**, resolve it first. Timon runs only one review at a time.

A `code` or `merge` task of a Git project never runs in the project's own folder, the checkout you and every agent share. When its base branch does not exist, or its worktree cannot be created, the task is blocked with the reason: create the branch or change the task's base, then move the task back to Pending. When a task is merged, its base branch moves by reference only: your checkout, its files and its current position stay as they are, unless you stand on that base branch yourself.

Creating a worktree checks out every tracked file, which takes a while on a large repository or on a disk slowed down by an antivirus. Timon waits for as long as git reports its progress (`Updating files: 55% (4760/8608)`). When git reports nothing for 2 minutes, Timon stops it with every process it started, removes the half-made worktree, keeps its branch, and blocks the task with git's last line. Raise **Worktree creation without progress** in **Settings → Missions → Cleanup** (`TIMON_WORKTREE_ADD_STALL_MS`, in milliseconds) for a repository that slow, then move the task back to Pending. A task never starts in a worktree whose checkout is unfinished: while git still writes it, the task is blocked and says so.

Once a task's whole chain is done (its review passed and its merge recorded), its worktree folder and its branches (`timon/task/<id>`, `timon/merge/<id>`) are removed by the automatic cleanup, as soon as no mission of the chain is still running, or after **Grace before cleanup** in **Settings → Missions → Cleanup** (`TIMON_WORKTREE_GC_GRACE_MIN`, 30 minutes) otherwise. In a job that lands through a pull request this happens once the work is in the job's integration branch, without waiting for the pull request: the integration branch holds the work. Nothing is removed while a task of the chain is not done, while the worktree holds a change never committed, or while its commits are in neither the merge, the base branch nor the remote's target branch.

A worktree starts with the tracked files only. Timon links the installed `node_modules` of the main checkout into it, and you can ask for more: list folders in a `.worktreelinks` file at the root of the repository, one path per line (`#` starts a comment), and every task worktree links them from the main checkout. Use it for a folder git ignores and the agents need, such as a notes repository cloned inside your project:

```text
# .worktreelinks
docs
```

Timon links a listed folder only when it exists in the main checkout, when the worktree has nothing at that path, and when git ignores it **as a file**: a link is a file to git, so write `/docs` in `.gitignore`, not `/docs/`, or the link would show as a new file and could be committed. A path can sit inside an untracked folder, such as `.claude/skills` for an agent's project skills: Timon creates the missing parent folders when git ignores them and they stay inside the worktree. A folder that does not pass is skipped, with a warning in the daemon log. Removing the worktree removes these links first, the `node_modules` ones included, never the folders they point to. When a link cannot be removed (on Windows, an antivirus or a process still exiting can hold it for a moment), the worktree is kept as it is and the removal fails with the link's path; the automatic cleanup tries again on its next pass. What an agent writes there lands in the main checkout at once, so two tasks writing the same file at the same time can overwrite each other: keep such writes short, and commit them right away.

The board works without Git installed, but the `code`, `review` and `merge` tasks of a project that is a Git repository need it: on a machine without Git they are refused when created, and an existing one is blocked with the reason "git not found on this host". A project folder that is not a Git repository keeps its code and review tasks. Install Git, then restart Timon. `timon doctor` lists what the missing Git switches off or reduces.

Every task agent receives the `timon-task` skill, and the `timon-worktree` skill when its task runs in a worktree: they tell it how to close its task, write a review verdict and integrate a branch. Each is a short text pasted into the task, with reference files next to it (`references/…`: creating and scheduling tasks, pipelines, landing, the merger's steps) that the agent reads only when its task needs them. Both ship with Timon and appear in **Marketplace → Skills**; Timon never overwrites a copy you edited, nor a reference file you edited, and puts back one you deleted.

Inspect a task with `timon task get TASK_ID` and its Git context with `timon worktree info TASK_ID`. Record a precise completion comment; for longer text use `--comment-file`.

```bash
timon task done TASK_ID --comment-file result.md --merged-sha FULL_MERGE_SHA
```

Only close work after it is actually complete. A `code-self` task requires the full 40-character merge SHA: without it the task stays blocked, and `timon task done` / `timon task mark-as-done` print its real status and the reason, then exit with an error. Use `timon task block TASK_ID --reason "…"` when a real blocker remains.

Timon checks a `merge` task before closing it as done: the branch it integrates must be in its base branch, and the merge SHA must be in the base, contain that branch and not be recorded already on another task. Otherwise the closing is refused with what to do. When the branch was already in the base before the merge task started, close it with the full SHA of the branch head.

Add `--summary "…"` (or the `summary` field of `kanban_mark_as_done`): one or two plain sentences saying what changed, for the person reading the chat. The comment stays the full report for the orchestrator.

## Custom pipelines

A Kanban pipeline is the line of steps that follows a task on its own: the
code, then its review, its merge, its doc. Besides the three built-ins, you can
write your own, for example a code step, a review allowed two rounds instead of
three, and a merge, with no doc step. A step of your own can carry
instructions for its agent and its own models, check what its agent hands over
before letting the chain go on, wait for your approval, and open the job's pull
request on GitHub.

The built-ins are listed and readable, but read-only: to start from one,
duplicate it, then change the copy.

Kanban pipelines replace the legacy pipeline templates: the **Pipelines
(legacy)** page (`/pipelines`), `timon pipeline`, the `pipeline_*` agent tools
and the plugins' `ctx.pipelines` still work, and say they are deprecated. They
were templates you ran to create a set of tasks; a Kanban pipeline is what
runs after a task, step by step. New work belongs in Kanban pipelines.

### The pipeline editor

**Pipelines** has its own entry in the side menu, right after **Kanban**: the
pipelines serve the board, the workflows and the projects' adjustments alike.
The page keeps its address (`/kanban/pipelines`), and you also reach it from
**Pipelines** next to **New task** on the board, from **Edit** on a pipeline
in the planner card, and from **Open the Pipelines page** under **Pipelines for
this project** in a project's settings. It has two tabs at the same level, each
with one line on what it holds: **Pipelines**, described here, and **Steps**,
the step types the pipelines assemble ([The step library](#the-step-library)).
The menu entry stays lit on both. The **Pipelines** tab lists the
**Built-in** pipelines, then **Mine**, and draws the selected one. Opened
while the board shows one project, it names that project's agents:

- the chain of one part as a stack, **× N parts, in parallel**; the steps a job
  runs once (the built-in `code-group`'s grouped merge, the GitHub and plugin
  steps) sit after it, marked **once per job**;
- on each step card, its title and icon, who runs it in plain words
  (**run by a Reviewer agent**; for a step saved before agent types, **run by
  acme.reviewer, the review agent of the project**, or **run by test-coder**
  for an agent the step names), an instructions badge (**no instructions** or **own
  instructions**) and a **Leaves when** band with its proofs in plain words;
  what a kind always does (a review only when the branch has changes, a merge
  only in a Git project, a doc only when an agent holds the librarian role)
  shows as grey lines;
- the arrows between steps: a pass leads to the next step; an arrow that goes
  back to an earlier step, whatever its outcome (a fail in red, a pass in
  green, a timeout in grey), is dashed on the left of the stack with its
  maximum of rounds (**max 3**). Each step a loop can run again says how many
  times a chain may run it (**runs at most 10 times per chain**). An arrow the
  daemon does not run (a timeout on a step that never expires) is drawn faded,
  **not run**.

The pipeline's name, its badges (**mine**, **not saved yet**…) and its
actions (**Delete**, **Save**) sit in one bar over the canvas and the
inspector; the list of pipelines runs the full height of the page on the
left.

Selecting a step opens it in the inspector, from top to bottom: its **Built-in
behaviour** (not editable); **Run by**, the agent type that runs it or **A
person**, and for an agent type its **Repository** and **Passes when**, each
with one line on what the choice means ([Steps run by an agent
type](#steps-run-by-an-agent-type)); the **Agent** (**Model, backend**,
**Fallback**, **Instructions for this step**, then the **Generated context**,
**Workspace rules** and **Closing rules** Timon adds itself, shown locked);
what it **Hands over**; when it **Leaves when**; and where it goes **Then**.
There is no kind to choose: what Timon does with the step follows from its
repository setting.

A built-in opens read-only, with **Duplicate to edit**. In a pipeline of your
own you can rename it, insert a step with the **+** on an arrow (**Insert a
step**: each step template by its icon and name, the built-in code, review,
merge and doc steps, **Person's step** ([A person's step](#a-persons-step))
and the steps of **your step library**, linked to their template; the menu
ends with **Create a new step type…**, which opens the **Steps** tab on a new
template while your pipeline's changes wait: **Save** brings you back with a
step of that type inserted at that **+**, **Cancel** brings you back with the
pipeline unchanged), add a step run once per job with the **+** after the
stack, remove a step, and choose who runs a step, its models (from the live
catalogue), instructions, contract fields, proofs (clicking one opens what it
checks, its settings and what happens otherwise), where each way out leads
under **Then** (**On pass**, **On changes requested**, **When the deadline
passes**: any other step, an earlier one included), its **Max rounds** and its
**Visit budget** ([Loops and visit budgets](#loops-and-visit-budgets)). **New**
starts a pipeline from scratch, **Delete** removes one after a confirmation.

A new pipeline starts empty: its canvas holds only **Add the first step**,
which opens the same list as every **+** (the built-in steps, **Person's
step**, your step library, **Create a new step type…**). Nothing is filled in
for you. **Save** on a pipeline with no step is refused, with a line under the
canvas saying a step is needed. A duplicate keeps the copied steps.

**Replace with…**, in a step's menu on the canvas (**⋯** on its card) and in
the inspector, opens the same list and puts the step you pick in place of this
one. The step keeps its id, its place and its arrows; it takes the new type's
settings: who runs it (an agent type or a person), repository, **Passes when**,
contract, instructions, models and icon. An arrow the new step cannot carry
goes, for example the arrow taken on changes requested when the new step
cannot fail, or the deadline's arrow when it is no longer a person's step;
what went is listed under the step until your next change. A replacement the
daemon refuses, a merge with no code step before it for example, shows on the
step at **Save**, like any other problem, and the pipeline is not saved until
you fix it. Built-in pipelines stay read-only.

On a step linked to a template that sets a model, the model pickers say
**From the step template** and their reset gives the template's model back:
such a step runs on the template's model until you pick another one. To run it
on the agent's own model, **Detach from the template** first. When the
template never switches to a fallback model, **Never switch** stays ticked;
pick a fallback model to switch anyway.

**Save** sends the whole pipeline. A problem the daemon finds shows on the
faulty step and field (**Not saved: 1 problem, shown on its step.**). When
someone saved the same pipeline meanwhile, your change is not written over
theirs: **Reload** shows the current version and drops yours. Your unsaved
changes stay while you move around the page; closing or reloading it, or
leaving it through one of its own links, asks first.

Without the right to manage Kanban pipelines, the page is read-only and says
so.

Each setting of the inspector shows its label above its control, and what the
control means or resolves to ("from the agent", the agent of the
type, [chosen as above](#steps-run-by-an-agent-type)) in a lighter line under it.

### A pipeline's integration

A pipeline also says how its work reaches the project, once for every job
that follows it: its **Integration**. It is a setting of the pipeline, not of
a step. On the canvas of a pipeline with a step that touches the repository,
one marker below the last step says it in one sentence, such as "On a branch,
merged into the target at the end". It is not a step: it never moves, is never
replaced and takes no arrow. Clicking it opens the **Integration** panel in
place of the step's settings, with one choice among four, each with a line
saying what happens to the work:

- **As the project** (the default): the project's integration setting decides.
- **Directly in the target**: no shared branch; each part starts from the
  project's target branch and lands there.
- **On a branch, merged into the target at the end**: the job's parts gather
  on one branch, named after the job's title, which lands in the target the
  way the project lands (a merge on your machine, or a pull request in a
  project set to pull requests).
- **On a branch, kept**: the parts gather on one branch, and the work stays
  there until you land it from the **Jobs** widget.

The planner card uses the same sentences, with the project's target branch
named in place of "the target".

**As the project** keeps what a pipeline always did: the project's
integration setting decides ([Land a job through a pull request](pull-requests.md)).
A project that lands through pull requests then gets one branch per job and
its pull request; a project that merges locally gets no job branch, each part
merging into the target. The built-ins follow the project and open read-only:
duplicate one to choose another integration. A pipeline with an **Open a pull
request** step always works on a branch and ends with its pull request: the
panel shows it read-only, and the marker says the step above opens the pull
request. A pipeline with no step that touches the repository has no marker
and no integration.

The integration is saved with the steps. In a pipeline file of `timon task
pipeline`, it is `"landing": { "branch": "job" | "target", "finish": "merge" |
"keep" }` beside the steps; it is refused on a pipeline with no step that
touches the repository, as `target` beside **Open a pull request**, and with
`finish` beside `target`. A chain freezes it with the rest of its pipeline.

A project does not adjust a pipeline's integration: it already has its own
integration setting (pull request or local merge, target, prefix), which a
pipeline that follows the project reads, and an
[adjustment](#adjust-a-pipeline-for-one-project) that names the `landing` is
refused. What wins, from weakest to strongest: the project's setting, then the
pipeline's integration, then the change you make on the planner card for one
series ([Let an agent plan the work](#let-an-agent-plan-the-work)).

### Steps run by an agent type

A step is its own type: "Write the article", "Check the figures" or "Security
review" is not a renamed code or review step. Its template says which **agent
type** runs it, an agent role (coder, reviewer, merger, research, ops, or a
role you created on the roles page), and two settings, filled in from the
agent type and editable:

| Setting | Values |
| --- | --- |
| `repository`, what the step does to Git | `none` (no Git: writing, research, images; the agent works in its own folder), `reads_worktree` (it sees the chain's work and commits nothing), `writes_worktree` (it commits in the chain's worktree; the first such step creates it), `merges_branch` (it lands the chain's branch, and proves the merge commit) |
| `passWhen`, how it passes | `{ "rule": "contract" }` (its closing meets its output contract), `{ "rule": "decision", "field": "<enum field>", "passing": ["<value>", …] }` (that field takes one of the passing values; any other value fails it and takes its `fail` arrow), `{ "rule": "approved_by_human" }` (a person approves it, [Wait for your approval](#wait-for-your-approval)) |

A coder writes the worktree and passes on its contract; a reviewer reads it
and decides on a `verdict` field (`pass` passes); a merger lands the branch
and proves its `merged_sha`; any other type works without Git and passes on
its contract.

**Who runs it.** An agent of that type in the task's project; the step names no
agent. When the project has several, Timon takes, in this order:

1. the agent you chose for the task, if it is of that type: for the entry step,
   and when a code step is done again (after a review asked for changes, for
   instance);
2. else the agent [pinned](#which-agent-and-model-run-a-task) to the matching role, if it is of
   that type (`code` for a coder, `review` for a reviewer, `merge` for a merger,
   `research`, `chore` for ops, `doc` for a librarian; for a role of your own,
   the role of the step's task);
3. else the **least busy** (the fewest tasks waiting or running, ties by name),
   chosen when the step's task is dispatched.

An agent whose folder no longer exists is passed over while another of the type
can work. When the agent you chose does not run the task, its creation says who
will, and why.

A pipeline is offered in a project only when every agent type it
uses has an agent there; otherwise the planner card and the **New task** form
show it disabled with the reason (**Not available in this project: no research
agent in this project**), and `kanban_plan`, `kanban_add` and
`timon task create` refuse it. An agent of that type removed since the task
was created: the step's task is blocked with the reason before it starts, and
runs once you add one and put the task back in the queue.

**The entry step is yours to choose.** The first step may be a step of any
agent type, or a person's step. The task the planner creates for each part
follows it: a code task when it writes the worktree, a chore otherwise
(`timon task create` and `kanban_add` give the task that type when you leave
it out, and refuse another). A person's entry step waits for that person, as
any person's step does, before the chain goes on. The one rule left: in a
pipeline where some step touches the repository, a step that writes the
worktree comes before any step that reads it or lands it, on every path. A
pipeline with no step that touches the repository runs in a project without
Git.

The built-in templates `code`, `review`, `merge` and `doc` show the coder,
reviewer, merger and librarian agent types, and run exactly as before: the
built-in pipelines do not change. Pipelines and templates saved with a kind, a
post or a named agent (below) keep reading and running as they were written.

### Kind and runner of a step

This section describes the steps saved before agent types, which keep running
as written. A step has a **kind**, what Timon does with it (a code task, a review and its
verdict, a merge and its sha, a doc), and a **runner**, the agent that does it.
The two are told apart: the card's title and icon are the kind's, its second
line says who runs it.

**In the editor.** Such a step shows the agent type it stands for: its
post's (the `review` post is the reviewer type), or the role of the agent it
names. A line under **Run by** says what it was saved with, and **Run it by
the … type** (or picking a type) converts it: its post and named agent go,
its repository setting and pass rule follow from its kind and proofs, and its
arrows stay. Until you save, it keeps running as written. The editor no longer
offers a kind, another post or a named agent. A doc step keeps running on the
librarian's post.

**Run by, as saved.** A step saved before agent types runs on one of:

- the agent of the project role named after its kind (`code`, `review`,
  `merge`), as every built-in does;
- the agent of another project role (`research`, `chore`…); the planner then
  shows the step's models under that role;
- a named agent, which runs the step whatever the project's roles say. Its own
  model is the step's default (below the step's models and the planner's
  choice, as always); the project role's settings belong to that role's agent
  and do not apply to it.

**Where a named agent runs.** A named agent works in its own folder, so it
only runs tasks of the project its configuration names (`project`; a folder
that sits inside the project's folder is not enough), and only when
that folder is in the project's own Git repository: an agent outside Git, or
in another repository, makes the pipeline **not available in this project**
(**… test-coder, who runs the review step, works in another repository**), and
saving a pipeline that names such an agent is refused. A project whose folder
is not a Git repository cannot run a pipeline that names a step's agent.

**One repository per chain.** When a pipeline names the agent of at least one
step, every code, review and merge task of its chains works in the project's
Git repository, whoever runs it: the named agents, the agent of each other
step's project role, and the agent you create the task on, which runs a step
whose role has no agent yet. If one of them works elsewhere, the pipeline is
**not available in this project** (**… the agent that would run the merge step
works outside this project's Git repository**), and the task is refused when
created. A review, merge or repair task whose agent moved out of the
repository afterwards is blocked with the reason before it starts. A doc task
does no Git work and is not concerned. A pipeline is available in a project when
every step an agent runs resolves to an agent there: the named agent belongs to
the project, or the project's role has an agent (Timon creates one when the
project has a folder). Otherwise the planner card and the **New task** form
show the pipeline disabled, with the reason (**Not available in this project:
no agent for the review step**, or **… test-coder, who runs the review step,
is not in this project**), and `kanban_plan`, `kanban_add` and
`timon task create` refuse it for that project, naming the step. A task in no
project is judged the same way: a pipeline whose code step names an agent runs
in that agent's project; one where only a later step names an agent has no
project to run in, and is shown disabled and refused. An orchestrator that
creates the task must also be allowed to delegate to every agent the
pipeline's steps name (its **Orchestrates** list), as it must for the task's
own agent: the creation is refused otherwise. With a
project open in the editor, a named agent of another project is said under the
picker.

### From the CLI and agent tools

```bash
timon task pipeline list                         # the built-ins first, then yours
timon task pipeline duplicate full --id careful --name "Careful"
timon task pipeline get careful > careful.json   # edit the steps in this file
timon task pipeline update careful --file careful.json --version 1
timon task pipeline delete careful
```

`timon task pipeline create --name "Careful" --file steps.json` creates one from
scratch. The file holds the steps, either as an array or as the `steps` of the
object `get` prints, so a pipeline you read can be edited and sent back.
`--version` on `update` is the version your change starts from: when someone
saved a newer one meanwhile, your change is refused instead of overwriting
theirs. Agents read the pipelines with the tools `kanban_pipeline_list` and
`kanban_pipeline_get` ([Tools Timon gives agents](agent-tools.md#pipelines-and-routines))
and propose new ones ([An agent proposes a pipeline or a
step](#an-agent-proposes-a-pipeline-or-a-step)); writing is the CLI's and the
editor's only: an agent never writes one (see
[Who can see and change a pipeline](#who-can-see-and-change-a-pipeline)). The
commands are listed in the [CLI reference](cli-reference.md).

### An agent proposes a pipeline or a step

Ask an agent to design a pipeline ("a code step, two reviews on different
models, then a merge") or a step template, and it answers with a **proposal**:
a card in your conversation with it. Nothing is stored until you decide.

The card shows what you would get:

- for a pipeline, its steps on a read-only canvas, with their arrows (backward
  ones included) and visit budgets, then each step's runner or the person it
  waits for, its models (and its fallback models, when it picks them or turns
  them off), and the steps that write on GitHub or another remote;
- for a step template, who runs it, its models and fallback models,
  instructions, contract and proofs;
- for a change of one of yours, what differs from its current version;
- the agent's reason, in a sentence or two.

Then:

- **Create** (a new one) or **Apply** (a change) stores it as if you had saved
  it from the editor: it is yours, the models it names must be ones your
  account may choose, and you are the person recorded as allowing its remote
  writes. Creating needs **Create, update and delete Kanban pipelines**.
- **Open in the editor** opens it in the pipelines page (the **Steps** tab for a
  template), filled in and not saved: change what you want, then save it
  yourself. If you already have unsaved changes there, you are asked before
  they are replaced. A change is saved from the version the agent proposed it
  against, so one saved over meanwhile is refused rather than overwritten. A
  change of a pipeline or template deleted and created again since under the
  same id is not opened: it was made for the one that is gone, and if it is
  replaced while you edit, saving is refused the same way.
- **Dismiss** closes the card.

A pipeline whose steps come from your step templates is shown, and stored,
with the exact template versions the card resolved: a template version
published after the agent proposed changes nothing to what you create.

The agent hears your decision as a message. A change proposed from a version
that someone saved over meanwhile is refused when you click, and so is a
change of a pipeline or template deleted and created again since, or a
pipeline whose step template version was deleted (or deleted and created
again) since: ask the agent to propose it again from the current one. A new pipeline or template is
stored under the id its card shows; if that id was taken meanwhile, the click
is refused the same way. A proposal you leave alone expires after 7 days.

Agents propose with `kanban_pipeline_propose` and `kanban_step_propose`, and
read the outcome (pending, accepted, dismissed or expired) with
`kanban_proposal_get`; the CLI equivalents, inside a mission, are
`timon task pipeline propose`, `timon task step propose` and
`timon task proposal get`. A proposal is checked as a save would be, an id
already taken included: a refused one names the faulty step and field by their
position, repeats none of the values the agent sent, and no card appears.

### The step library

A step you use in several pipelines (a security review, a release note, a
second opinion on another model) is written once, as a **step template**, and
each pipeline step names it. A template holds what the step is, whatever
pipeline it sits in:

| Field | What it says |
| --- | --- |
| `name`, `icon`, `description` | How the step shows in the library and on the canvas |
| `executor` | Who runs it: `agent`, or `human` for a step a person takes ([A person's step](#a-persons-step)) |
| `agentType` | An agent's step: the agent role one of whose agents in the task's project runs it ([Steps run by an agent type](#steps-run-by-an-agent-type)) |
| `repository`, `passWhen` | An agent's step: what it does to Git (`none`, `reads_worktree`, `writes_worktree`, `merges_branch`; the agent type's default when left out) and how it passes (`contract`, `decision` on an enum field, `approved_by_human`; what its proofs say when left out) |
| `kind`, `runner` | A template saved before agent types: what Timon did with the step (`code`, `review`, `merge` or `doc`) and its post or named agent. Still read and run as written; sending an `agentType` in a change converts the template |
| `assignee` | A person's step only: `owner` (the chain's owner, the default) or `{ "user": "<account id>" }` |
| `instructions`, `backend`, `model`, `fallbackBackend`, `fallbackModel` | What the agent is told and the models of its task |
| `output`, `proof` | The contract it hands over and what lets it leave, as on a pipeline step |
| `capabilities` | What it does to the chain's branch: `writes_worktree` (a code step), `merges_branch` (a merge, or a code step that proves its own merge), `opens_pr`, or `none`. Timon fills them from the kind and the proofs; the graph checks of a pipeline read them |

`code`, `review`, `merge` and `doc` are the **built-in templates**: the steps
of `full`, read-only, at version 1. Every step of the built-in pipelines comes
from one of them, which a built-in shows in its steps' `template`, and behaves
exactly as before: a chain started on a built-in keeps the copy it always
kept, and a duplicate of a built-in writes its steps inline, as before.

The **Steps** tab of the Pipelines page (`/kanban/pipelines?tab=steps`) lists
the built-in templates, then yours, with their version. A built-in opens
read-only, with **Duplicate to edit**. **New** starts a template of your own:
its name, a description and an icon (the list shows each icon beside its
name), then the same fields as a step in the pipeline inspector, label above
field: **Run by**, an agent type (with **Repository** and **Passes when**,
filled in from the type and editable, then its models and instructions; [Steps
run by an agent type](#steps-run-by-an-agent-type)) or **A person** (who
answers, the instructions they read, and a preview of the form they fill in),
what it **Hands over** and when it **Leaves when**. There is no kind to
choose. The agent types are the roles of your instance: **Manage agent types**
under the picker opens the roles page, where you create one. A template saved
with a kind or a named agent says so under the picker, with **Run it by the
… type** to convert it. The template's name, badges and actions sit in one bar
above its fields, as in the Pipelines tab. Where the chain goes next is not
set here: each pipeline that uses the step sets it. **Save** writes a new
version from the one you opened (a field you clear goes back to its default);
a problem shows on its field, and someone else's save in between asks you to
reload. **Duplicate** and **Delete** do what they say; a template a pipeline
still uses is not deleted, and the message names those pipelines. Your
templates then show in the **+** of every pipeline's canvas, under **From your
step library**.

From the CLI, duplicate a template to start your own:

```bash
timon task step list                                   # the built-ins first, then yours
timon task step duplicate review --id security-review --name "Security review"
timon task step get security-review > review.json      # edit its fields
timon task step update security-review --file review.json --version 1
```

`timon task step create --name "Security review" --file review.json` creates
one from a file holding its fields. An update replaces the fields you send and
keeps the others: a field you leave out of the file is never cleared. To put
one back to its default, name it in `--reset` (`reset` in the REST and MCP
calls): `icon`, `description`, `runner`, `assignee`, `instructions`,
`backend`, `model`, `fallbackBackend`, `fallbackModel` or `capabilities`. A
reset model lets the agent running the step use its own again:

```bash
timon task step update security-review --reset backend,model --version 2
``` Agents read the templates with the tools
`kanban_step_list` and `kanban_step_get`, and propose new ones; as for
pipelines, writing is the CLI's and the editor's only.

In a pipeline, a step names its template with `template`, its id and the
version it was made from, `"security-review@2"` (an id alone takes the latest
version, which saving then writes down). Saving fills the step's kind, runner,
instructions, models, contract, proofs and capabilities from the template; the
step keeps what belongs to its place in the pipeline (`on`, `maxIterations`,
`maxVisits`, `terminal`) and may set its own:

- `role` and `agent`, which replace the template's runner;
- `instructions`, when it has some (an empty text keeps the template's; a value
  that is not text is refused, as on a step written without a template);
- `backend` and `model`, or `fallbackBackend` and `fallbackModel`, each pair
  replacing the template's;
- more `output` fields and `proof`s. A field of the template is never changed
  or removed: a step that declares it differently is refused;
- for a person's template, its `assignee`, which replaces the template's, and
  a `deadlineHours` with its `timeout` transition ([A person's
  step](#a-persons-step)).

In the pipeline editor, a step made from a template says so above its
contract. The fields and proofs the template gives are shown as they are; the
ones you add stay yours to change or remove, and the step keeps its template.
To rewrite what the template gives, choose **Detach from the template**: the
step is then written out in full in the pipeline, and no longer follows the
template. Who runs such a step is the template's: its **Run by** is shown,
not offered, until the step is detached.

A step made from one of your templates carries its `capabilities`, plus what a
proof it adds gives its kind (a code step that adds a `merged_sha` proof also
merges its branch). Timon sets them when you save: a step sent back as it was
read keeps them, and any other value is refused. A step written inline, or made
from a built-in template, has none written: its capabilities follow from its
kind and proofs.

Each change to a template writes a new version and keeps the earlier ones: a
pipeline keeps the version it names until you save it with another, so editing
a template never changes a pipeline behind your back. A chain keeps the
resolved steps it started with, like the rest of its pipeline.

A template belongs to the account that wrote it, as a pipeline does: a
pipeline uses the templates its owner sees. On an install with no account yet,
what the CLI saves belongs to the operator, who sees every template. Deleting a template is refused
while a pipeline uses it, and the refusal names your pipelines that do (the
others are only counted). When a template a pipeline uses is no longer one its
owner sees, the pipeline is shown unavailable when you launch work, and a task
already created with it is blocked at its first start, as with a deleted
pipeline.

### Steps, contracts and proofs

Each step has these fields:

| Field | What it says |
| --- | --- |
| `id` | The step's name in the pipeline, in lowercase letters, digits, `-` or `_` |
| `kind` | `code`, `review`, `merge` or `doc` for a part, or `human` for a part step a person runs ([A person's step](#a-persons-step)); `open_pr`, `wait_checks`, `wait_remote_review`, `wait_remote_merge` ([GitHub steps](#github-steps)) or a plugin's kind ([Plugin steps](#plugin-steps)) once per job |
| `template` | Optional, on a `code`, `review`, `merge`, `doc` or `human` step: the step template it comes from, `<id>@<version>` ([The step library](#the-step-library)) |
| `capabilities` | Set by Timon on a step made from one of your templates: what it does to the branch, which the graph checks read ([The step library](#the-step-library)) |
| `role` | The project role whose agent runs the step (`code`, `review`, `merge`, `research`, `chore`; see `timon project roles`): that role's agent, settings and planner models run it, and its `kind` still decides what the step does. A `doc` step has the `doc` role by default and runs on the agent that holds the librarian role, or another role; no other step can have the `doc` role. The wait steps and plugin steps, which the daemon runs, have none |
| `agent` | Optional: an agent that runs a part step instead of the agent of its `role`, which stays the step's post for the planner's models. Only in a pipeline of your own, never on a step run once per job; saving checks that the agent exists and works in its project's repository. The pipeline then only runs in that agent's project ([Kind and runner of a step](#kind-and-runner-of-a-step)) |
| `on` | Where the chain goes next on `pass`, `fail` and `timeout`: any part step, forward or back to an earlier one (a loop), never the step itself. Only a person's step with a deadline leaves on `timeout` |
| `assignee` | A person's step only: who it waits for, `owner` (the chain's owner, the default) or `{ "user": "<account id>" }` |
| `deadlineHours` | A person's step only, optional: after this many hours (1 to 2160) it takes its `timeout` transition, which it then needs. Without it, the step never expires |
| `maxIterations` | This step's own rounds, from 1 to 10 (3 by default): with 2, the second time this step sends the work back, the chain stops, whatever other steps sent back. **Max rounds** in the editor |
| `maxVisits` | Optional: how many times one chain may run this step, from 1 to 10; without it, 10 ([Loops and visit budgets](#loops-and-visit-budgets)) |
| `terminal` | The step whose completion ends the chain and releases the tasks waiting on it |
| `instructions` | Text for the agent that runs the step |
| `output` | The contract: the fields the step's agent hands over (**Hands over**), each typed and required or not |
| `proof` | What lets the step leave (**Leaves when**): a review's verdict (`review_verdict`), a merge's commit (`merged_sha`), your approval (`approved_by_human`), the forge's state on a wait step (`checks_green`, `pr_merged`) or a plugin's proof |
| `backend`, `model`, `fallbackBackend`, `fallbackModel` | The models of the step's task ([Instructions and models of a step](#instructions-and-models-of-a-step)) |
| `scope` | `part` (the default): the step runs in each part's chain. `job`: it runs once per job, after every part ([Steps run once per job](#steps-run-once-per-job)) |
| `createdBy` | Who creates a job step: `daemon` (the default) or `pilot`, the orchestrator of the job, from the plan's commands |
| `onFail` | `wait_checks` and `wait_remote_review` only: `ask` (the default) or `repair` (**On failure**, [GitHub steps](#github-steps)) |
| `config` | A plugin step's settings, as its plugin declares them ([Plugin steps](#plugin-steps)) |

A part's steps run in the order their transitions draw, not the order they are
written in, and a part may hold several steps of one kind (two reviews, a
second code round). Saving checks the graph:

- the first step is the entry step, the one the code task you create stands
  for: it is always a code step, the step that writes the worktree. Every
  other part step is reached from it by some transition;
- exactly one part step is terminal, and it can still be reached from every
  step. Only doc steps written after it may stop reaching it: they run once it
  released its dependents. A loop past the terminal step that never comes back
  to it is refused;
- a step that merges the branch comes after a step that writes the worktree on
  every path from the entry step, and a pipeline with a step that opens a pull
  request (run once per job) has a part step that writes the worktree.

These checks read what each step does to the branch (its capabilities, see
[The step library](#the-step-library)), not the name of its kind.

The graph is judged on the transitions a step can actually take: `pass` for
every step, `fail` only for a review, a step you approve, or a person's step
that proves a verdict, and `timeout` only for a person's step with a deadline.
A step reached only through a transition its step never takes counts as
unreachable.

These checks run when you save. A pipeline saved, or a job started, before
steps could be ordered freely keeps running as it was written; its doc step,
which then followed the end of the chain without a transition, is read as the
terminal step's `pass`. Saving it again applies the checks above.

A doc step may sit anywhere on the graph. A doc is written only where a
transition leads to it: a step whose transition goes elsewhere, or a chain that
stopped on a loop's limit, gets none. A doc on the way to the terminal step,
or the terminal step itself, is a step of the chain like any other: it is
written as soon as the step before it ends, and a terminal doc releases the
chain's dependents once it is done. A doc after the terminal step documents
the chain once it ended: it waits until the work has landed, and is skipped
when another task already depends on the step it would document.

What each kind always does still holds:
a review proves its verdict, a merge proves its commit; only a review, a step
you approve, or a person's step that proves a verdict has a `fail` transition,
and a review's `fail` never leads to
a merge (a merge waits for a passing review). The steps run once per job
follow their own rules below, wherever they are written. A backend or a model
the catalogue does not know (`timon backends`) is refused when you save. When
something is wrong, the refusal names the step and the field, for example
`step "review" (steps.1.maxIterations)`, and never repeats the value you sent.

#### Loops and visit budgets

A transition to a step written before the one that ends is a loop: a `fail`
back to the code step (the review loop), a `pass` from a merge back to a code
step for another round, a second review that sends the work back to the first.
Every loop is bounded twice:

- each step counts its own rounds, the times it sends the work back itself:
  with a `maxIterations` of 2, the second time it does, the chain stops. The
  rounds other steps started do not count. With a security review, then a UX
  review, both at 2, the security review may refuse once and accept the
  rework, and the UX review still has its two rounds. This holds for any step
  that sends work back: a review, an agent's decision, a person's step or an
  approval;
- every step counts its visits, however the chain reaches it, a forward
  transition included (a loop from a second review back to the first runs the
  second one again on the way forward): past its `maxVisits` (10 when it sets
  none, which is also the most it can set), the chain stops before running it
  again. This is the overall limit: whatever its loops, a chain always ends.

The `maxIterations` of a code step only counts what that step sends back: it
does not limit how often reviews ask it for a rework. To limit that, set its
`maxVisits`.

When a loop stops, the chain's first code task is blocked and its pilot is
told, as when a review loop reaches its cap: nothing more runs until a person
moves that task off **Blocked** and decides what follows. The built-ins keep
their review loop of three rounds.

In the pipeline editor, every step card of a part says how many times a chain
may run it, set with **Visit budget** in its inspector; on a step a loop runs
again, that line stands out, since it is what stops the loop.

#### Steps run once per job

A step with `"scope": "job"` sits outside the parts' chains: it has no `on`
transition, nothing leads to it, it is never `terminal`, and it runs after
every part, wherever it is written among the steps. Three sorts exist, each with its own
`createdBy`. A `daemon` step has a runner in Timon; a `pilot` step is a task
the job's pilot creates from the plan's commands, so it happens only when the
planner writes that command:

| Step | `kind` | `createdBy` | `role` | What it may carry |
| --- | --- | --- | --- | --- |
| The grouped merge | `merge` | `pilot` | `merge` | Like any merge step: `output`, `proof`, `instructions`, models |
| **Pull request** | `open_pr` | `pilot` | `merge` | `approved_by_human` in its `proof`, nothing else: no instructions, no model, no `output` |
| **Wait for checks**, **Wait for review**, **Wait for merge** | `wait_checks`, `wait_remote_review`, `wait_remote_merge` | `daemon` | none | `onFail` on the first two; the proofs `checks_green` (on `wait_checks`) and `pr_merged` (on `wait_remote_merge`); no instructions, no model, no `output` |
| A plugin's step | `<plugin-id>:<kind>` | `daemon` | none | `config`, an `output` and the plugin's own proofs; no instructions, no model, no `onFail` |

Who runs each of them:

- **The grouped merge** belongs to the built-in `code-group`: the planner writes
  its `timon task create --type merge` command only when the job runs
  `code-group` itself. A pipeline of your own runs as `full` does, each part
  through its own chain, so a duplicate of `code-group` keeps the step in its
  definition, but neither the planner nor Timon creates a grouped merge for it.
  To integrate each part, give your pipeline a `merge` part step; for one merge
  of the whole job, choose the built-in `code-group`.
- **Pull request** is the job's last task, which the planner writes
  (`--landing pr`) when the job lands through a pull request
  ([GitHub steps](#github-steps)). A code task you create on its own with
  `--pipeline` gets none.
- **Wait for checks**, **Wait for review** and **Wait for merge** are run by the
  daemon on the job's pull request, so they act only once **Pull request** has
  opened it.
- **A plugin's step** is run by the daemon once every part of the job is
  complete ([Plugin steps](#plugin-steps)).

The GitHub steps come in the order `open_pr`, `wait_checks`,
`wait_remote_review`, `wait_remote_merge`, each at most once, and a pipeline
that has them has no plugin step. A pipeline ending on a pull request whose checks it
waits for, then repairs on its own, reads:

```json
[
  { "id": "code", "kind": "code", "role": "code", "terminal": true },
  { "id": "pr", "kind": "open_pr", "role": "merge", "scope": "job", "createdBy": "pilot" },
  { "id": "checks", "kind": "wait_checks", "scope": "job",
    "proof": [{ "id": "checks_green" }], "onFail": "repair" }
]
```

The agent of a step closes it with its output: `kanban_mark_as_done` with an
`output` object, or `timon task done <id> --comment-file report.md
--output-file output.json`. Each field is checked against the step's contract:
a required field missing, a value of the wrong type or a field the step does
not declare refuses the closing, with the field named (for example
`output.decision: expected one of: approve, rework`), and the agent closes
again. `verdict`, `--merged-sha` and the comment still fill the fields your
proofs read, and the comment fills a `summary` field the output leaves out (a
`summary` the agent gives is kept as it is), so a pipeline duplicated from a
built-in closes as before. The three built-ins never check an output.

Some closings have no agent behind them:

- a mission that ends without closing its task (an agent on a backend without
  Timon's tools included) cannot hand over a required field: the task is
  blocked with the fields it lacks; with nothing required, it closes as before;
- **Merged outside Timon?** records the commit you give, without the contract;
- a task you close yourself on the board is your decision: the contract is
  not checked, and a review needs a `verdict: pass` or `verdict:
  changes_requested` line in its comment, as in a built-in pipeline.

### Instructions and models of a step

Each agent step's task carries, in this order, the task's brief, then the
output the previous step handed over (shown as data, never as instructions),
then the step's **Instructions for this step**, then what the step hands over
and how to close it, then the rules of its worktree. Without instructions, the
agent works from its own instructions, the generated context and the closing
rules.

A step's `backend` and `model` pre-fill the models of its task. From weakest to
strongest: the agent's own setting (the default, with the project's role) < the
pipeline step's models < the planner's choice at launch (per role, then per
group) < the task's own backend and model. The pipeline pre-fills, and you can
still override at launch ([Which agent and model run a
task](#which-agent-and-model-run-a-task)). A step's model only goes with its own
backend: a task sent to another backend runs on that backend's model.

When a backend runs out of quota, the fallback is read in this order: the
task's own fallback (`--fallback-backend`), then the planner's fallback for its
group, then for the series and its role, then the step's `fallbackBackend`,
then the automatic choices and Timon's global setting. A `none` stops there: a
step's `none` (**never switches** in the editor) only applies when the task and
the planner chose nothing.

A backend a step names (`backend` or `fallbackBackend`) is judged like a task's
own: an account without the privileged-config permission may only name a
backend that asks you before each tool use, or a remote one. That is checked
when the pipeline is saved, when a task or a planner answer chooses it, and
when its first task starts, for the account that owns that task; a refusal
there blocks the task with the step and the field named.

### A person's step

A step can be run by a person instead of an agent: a design sign-off, a
legal check, a test on a real device. Write it as a step template whose
`executor` is `human` ([The step library](#the-step-library)), or inline with
`"kind": "human"`. A person's step has no role, agent or model; it has:

- an **assignee**: `owner` (the default), the account that owns the chain's
  code task, or a named account, `{ "user": "<account id>" }`. Saving checks
  that the account exists and is not disabled, without repeating the id you
  sent. A plugin's pipeline always leaves it to the owner;
- **instructions** for that person, and an **output contract**: the form they
  fill in, one field each (a choice for an `enum`, a text, a list of files or
  links…). A contract with no field makes closing the step the whole answer;
- optionally one **`review_verdict` proof** on an `enum` field of that form:
  the step takes `pass` when the person picks the value it names, `fail`
  otherwise. One at most, since the form has a single verdict field. It proves
  nothing else: no merge, and never an approval, since the step already is one;
- optionally a **deadline**, `deadlineHours`, which goes with a `timeout`
  transition: once that many hours have passed with the step still open, the
  chain takes it. Without a deadline, nothing expires.

A person's step is a part step like any other: transitions lead to it and
from it anywhere on the graph, it counts its visits against its budget, and it
can be the terminal step (its dependents wait until it passes). It is never
the entry step, and a built-in pipeline has none. A code step that leads to it
always does, even when it changed nothing, works outside Git or its branch was
merged by hand: the sign-off is what the pipeline asks for. The same holds when
a review or a merge stands between them: with nothing to review or merge, Timon
skips those steps and opens the person's step they lead to. In a pipeline that
has a person's step, every task that depends on any task of the chain from
outside it waits until the chain reaches its terminal step, whatever its type
(a review, a doc or a merge created next to the chain included) and whatever
the branch holds; only the chain's own steps go on. A chain that stops before
its terminal step keeps them waiting, as a built-in chain stopped before its
merge does, until someone takes it up. A wait for a person never runs out: it
lasts until they answer, or until the step's deadline.

When the chain reaches it, Timon creates its task and the assignee gets a
notification. No agent ever picks that task up, and nothing closes it but its
form: an agent closing it, a plugin with access to the task, or a person moving
it to done on the board, is refused. The step's outcome is read from the
form's answer, never from the task's comment. The assignee, or a superadmin, opens the form from a browser session
signed in to the app and sends it once; a second sending is refused, as is one
that arrives after the deadline, which closes the step as timed out there and
then. The answer is checked against the
contract, each faulty field named without repeating what was sent, then the
proof decides the transition. What the person handed over reaches the next
step's brief as data, never as instructions. An agent never answers for them:
the daemon token, a mission's token, a plugin and a paired device are refused,
and no tool or CLI command reaches the form.

A named account that can no longer sign in when the step opens blocks its task
with the reason, instead of asking someone else: choose another assignee in
the pipeline, or a superadmin closes the step once the task is back in the
queue.

In the pipeline editor, the **+** on an arrow inserts a **Person's step** with
a decision (`approve` passes, `changes_requested` fails) and an optional
comment, or one of your person's templates. Its inspector shows, in place of
an agent: **Who answers** (**The chain's owner**, or **A specific person…**,
picked from the people of the instance when you may list them, else by account
id; on a step taken from a template that names a person, choosing the chain's
owner is kept as `owner`, so the template's person never comes back at the
save), the **Instructions for the person**, its **Deadline** in hours (setting
one adds a **When the deadline passes** way out to the next step, clearing it
takes that away) and **The form the person fills in**, drawn from the contract
as it stands, the choice that passes marked.

On the board, the step's card sits in the [Needs you](#needs-you) column. It
says **Waiting for your answer** to the person who may answer it (with its
deadline, when it has one) and **Waiting for a person** to anyone else,
without naming them. **Answer** opens the step's instructions and its form,
and **Send the answer** closes the step. A required field left empty, or one
the contract refuses, is said on the field; a step that no longer waits
(answered, past its deadline, its task moved) closes the dialog and says so.

To judge without searching, the form also shows **What was done**, the closing
comment of the chain's last code task, and **Previous review**, the comment of
the review that followed it, each folded to three lines. **Open the code task**
shows when you can read that task.

The notification opens the step's form directly. This is how a named person
answers a step in a chain that is not theirs: they need no access to the
chain's tasks, which stay their owner's. The step has its card on their board,
and they see its instructions, its form and those two closing comments,
nothing else of the chain.

### Wait for your approval

A person's step is the general way to put someone in a chain. When an agent
does the work and you only decide whether it goes on, add your approval to
its step instead. Any part step of your own pipeline can leave only once you
approve it: in the
editor, **Leaves when → Add a proof: Approved by you**, or `{"id":
"approved_by_human"}` in the step's `proof`. It names no field, a step has one
at most, and the built-ins never carry it.

When that step's agent closes it, its output is checked as usual, then its
other proofs: a review whose verdict sends the work back takes its `fail`
transition without asking you. Only a step that passed them waits. Its task
stays done; what waits is its chain: nothing follows the step, no doc is
written, the tasks that depend on the step, or on a chain whose terminal step
it is, stay on hold, and a restart of Timon keeps the request. Nothing
expires.

You get a notification, and the task's card moves to the [Needs
you](#needs-you) column, reading **Waiting for your approval**. **Answer**
opens the task, where you see **What the step handed over**, then:

- **Approve**: the chain goes on with the step's next step, or ends there and
  releases its dependents when the step is terminal;
- **Request changes**, with a comment saying what to change: the chain takes
  the step's `fail` transition, to whichever part step it names: a code step
  (a new round of the work), a review step (a new review of the code, for a
  merge or a doc you send back), or a merge again. A code or review round
  reads your comment, as data, in its brief. Past the loop's bounds ([Loops
  and visit budgets](#loops-and-visit-budgets)), the chain's first code task
  is blocked, as for a review loop. A step with no `fail` transition leaves
  the chain waiting, and its pilot is told. Tasks that depended on the step
  you sent back keep waiting: make them depend on the chain's first code task
  instead.

Who decides is fixed by the chain's root task, the code task the chain started
from (for **Pull request**, the pull request task itself), never by the task
that waits:

- the account that owns that root task can decide;
- a superadmin can decide every approval;
- nobody else can, not even an account that reads every user's Kanban tasks:
  the task shows them whose approval it waits for, without **Approve** or
  **Request changes**. A root task that belongs to no account can only be
  decided by a superadmin.

The decision is taken from a browser session signed in to the app, and once:
a second decision is refused, whoever sends it. An agent never decides: the
daemon token, a mission's token, a plugin and a paired device are refused, no
tool or CLI command reaches these decisions, and the pilot is only told that
the chain waits for you.

### GitHub steps

A pipeline can also say how its job reaches GitHub, with steps run once per
job, after every part, in this order. Each one is optional, but a wait step
needs **Pull request** before it:

- **Pull request** (`open_pr`): the job's last task, the one the planner's
  commands already create (`--landing pr`). It runs on the project's merge
  role; the daemon pushes the job's branch and opens the pull request after its
  own checks, never an agent. It leaves once the pull request is open.
- **Wait for checks** (`wait_checks`): leaves once every check of the pull
  request passed (skipped ones count as passed).
- **Wait for review** (`wait_remote_review`): leaves once a reviewer approves
  the pull request on GitHub.
- **Wait for merge** (`wait_remote_merge`): leaves once the pull request is
  merged.

In the editor, the **+** after the parts offers the GitHub steps the pipeline
still lacks; removing **Pull request** removes the wait steps with it. The
daemon runs the wait steps itself, so they have no agent, no model, no
instructions and hand nothing over; a definition that gives them one is
refused. Their proofs are `checks_green` (on `wait_checks`) and `pr_merged`
(on `wait_remote_merge`), which name no field.

**Pull request** can also wait for your approval (**Approved by you before
pushing**, the `approved_by_human` proof): the job's pull request task then
waits on the board until you approve it, and nothing of the job is pushed or
opened before, whoever asks (the task's own `timon pr open`, or the board's
landing gesture). You are asked only once every part of the job is finished,
and an approval does not count while a part is reopened. Requesting changes
instead blocks the task with your comment; retrying it asks you again. The
wait steps never wait for a person.

Sending a bloc to a pipeline with **Pull request** in the Kanban planner
lands that pipeline's work through a pull request, even in a project that
merges locally: one integration branch cut from the remote's target, `--base`
on every task of the pipeline and the final pull request task, exactly as in a
project set to `pr` ([Land a job through a pull request](pull-requests.md)).
The project still needs what a pull request needs: its integration setting must
name the GitHub `account` and the `remote_url` (`timon project
set-integration <slug>`), and the `remote_url` must be the repository's GitHub
URL (a local path or another host is refused). Without them, the planner card
says which one is missing and holds the launch, and the plan is refused. A
pipeline without **Pull request** lands as its
[integration](#a-pipelines-integration) says, and every built-in keeps the
project's own setting.

A job branch has one pull request, so one set of GitHub steps. Each pipeline
of a plan gets its own branch, with its own pull request and steps; only when
you put two pipelines on the same branch (the same name, or the same existing
branch, on the planner card) must they have the same GitHub steps (the same
steps, **On failure** settings and approval); otherwise the planner refuses
the plan and names the two that differ. A pipeline without GitHub steps has no
say. Once planned, the job keeps that set:
planning it again with other GitHub steps is refused, planning it again with a
pipeline that has none (or a built-in) keeps its pull request and its steps,
even in a project that merges locally, and planning another job of the same
series on another branch changes nothing for it.

A pipeline that pushes and opens pull requests is a decision you take: the
first time you save one (a new one, a duplicate, or one that gains **Pull
request**), the editor asks you to allow it, and Timon records who allowed it
and when, shown on the pipeline (**Writes on GitHub**). That record is written
by Timon from your signed-in session (or the operator's CLI), never from what
is sent: a duplicate keeps the steps and records whoever duplicates it.

When a check fails or a reviewer asks for changes, **On failure** decides
what **Wait for checks** and **Wait for review** do:

- **Ask a person** (the default): nothing happens on its own; the job's
  pull request offers the repair to click, as it always did.
- **Repair automatically** (`"onFail": "repair"`): Timon asks for that same
  repair itself, with the same brief, once for each new head of the branch,
  one at a time, and within the job's three repairs. Past them, the job's
  pilot and you are told once that the job is yours to take over.

With **Wait for merge**, the tasks that depend on the job wait for the pull
request to be merged, as for any job that lands through a pull request.
Without it, the job ends once its last step is met (the pull request open, its
checks green or its review approved): a task that depends on it starts then.
The job's TO DO ideas and its doc tasks still wait for the merge.

### Plugin steps

A plugin can add steps of its own (a report, a merge request on another
forge…). Its steps are listed under **From plugins** in the **+** after the
part stack, with the settings the plugin declares in the inspector. Timon runs
them once every part of the job is complete, one after the other; the tasks
that depend on the job wait until they all passed, and a step that fails tells
the job's pilot and you. A step that writes on a remote system asks you to
allow it, as **Pull request** does. Writing such a plugin: [Kanban
pipelines](../plugins/kanban-pipelines.md).

### Choose a pipeline for a task

Name the pipeline when you create the `code` task:

```bash
timon task create --type code --agent shop.coder --pipeline careful \
  --title "Add the cart" --description "..."
```

A pipeline whose entry step touches no repository, or is a person's, starts
with a chore instead (`--type chore`, or no `--type` at all: the task takes
its entry step's type). `kanban_add` takes the same `pipeline`, and so does the promotion of an idea.
In the board's **New task** form, a code task offers your pipelines after the
three built-ins, and opens on the project's
[default pipeline](#a-projects-default-pipeline), else `full`; once the task
exists, its pipeline is fixed. A `code` or `chore` task created without
`--pipeline` starts in the project's default when it fits the task (its entry
step makes that type of task, and it can run there), else as before (`full`
for a code task, no chain for a chore). A task given no `--type` stays a plain
chore. A pipeline you cannot see is refused like one that does not exist.
A pipeline that cannot run in the task's project (a step's agent is in
another project, a role has no agent there) shows disabled with the reason,
and is refused with it. A task whose pipeline names an agent records its
project when you name none: the project of the task's agent, or of the code
step's agent.

In the Kanban planner, the **Pipeline** menu of each bloc lists, under
**A pipeline, on the Kanban**, the built-ins, then your own pipelines. Each
bloc follows its own pipeline (any but `code-group`, whose single merge
gathers a whole job). Each part's `timon task create` then carries its bloc's
pipeline.

The model rows follow the bloc's pipeline: one row per project role its steps
run on, the role each step names (a pipeline with a code and a review step
shows the coder and the reviewer; a review step run by the merger role shows
under **Merger**). Several
steps may share a role: they share its row, a model you pick there applies to
each of them, and so does a fallback. A step that sets its own model shows it
in its row, marked "from the pipeline": leave it as it is and the step's model
runs, or pick another model to override it for this series. When the steps of
a row set different models, the row lists each step's. A step that turns its
fallback off reads "no fallback (set by the pipeline)", and one that names
only a fallback backend reads that backend with its default model. Only models
are set on the card: instructions, contract and proofs live in the pipeline.

When you asked the agent for a given pipeline, it can propose it as a bloc's
destination: the bloc then opens on it, and you can still pick another. A proposed pipeline your account cannot use is ignored. A
[preset](#reuse-a-set-of-models-presets) keeps its pipeline too. A pipeline
that cannot run in the job's project is listed disabled with the reason; one
the agent proposed, a draft or a preset named falls back to `full`, and the
card says why. When the code step names an agent, each part's
`timon task create` carries `--agent` with it.

If the card cannot read your list of pipelines, it says so and offers a retry.
A pipeline of your own stays selected meanwhile, and **Launch** waits until the
list is read or you pick another pipeline.

### How a chain runs

The task then runs through your steps: Timon creates the next step when one
ends, follows a loop back up to its bounds (past them, the first task of the
chain is blocked for you to decide), and releases the tasks that wait on it
when the terminal step is done. Each task Timon creates for the chain records
the step it stands for, so two steps of one kind are never confused: the
second review follows the first because the pipeline says so, not because it
is a review. The steps run once per job
come after every part, each from whoever creates it ([Steps run once per
job](#steps-run-once-per-job)): the planner's commands for the grouped merge
and **Pull request**, Timon itself for the wait and plugin steps. What each kind always does stays true in any pipeline: a review only when
the branch has changes, no review or merge outside Git, a doc only when the
project has a librarian.

If a step goes missing (Timon stopped between two steps), Timon recreates it
within six hours, as it does for the built-ins; never past a loop's last round,
never while the chain waits for your approval, and never when the chain's
first task is blocked.

A workflow can start a pipeline too, and wait for its result before going on:
see [Run a Kanban pipeline](workflows.md#run-a-kanban-pipeline). The chain it
starts is an ordinary chain of the board.

### When a pipeline changes or goes away

The first task of a chain reads its pipeline once, as its owner sees it, and
the whole chain then follows that copy until its end:

- **Changed**: saving a pipeline increments its version. A chain already
  started keeps the version it started with; the next tasks follow the new
  one.
- **Deleted**: the chains that use it keep running on their copy. New tasks
  can no longer name it. A task created with it that has not started yet
  falls back to nothing: at its first dispatch it is blocked with the reason,
  before any mission starts or any copy is frozen, and stays blocked until you
  create it again with another pipeline. The same happens when its owner can
  no longer see the pipeline. Before any task exists, the planner card
  replaces it with `full` and says so: a pipeline picked in an earlier draft
  of the card, proposed by the agent or kept in a preset, and deleted since; a
  group's pipeline too (the group follows `full`, not the series pipeline).
- **Its step's agent is gone**: when the agent a step names was deleted,
  moved to another project or out of the project's repository after the task
  was created, the step's task is blocked with the reason before it starts,
  never run on the role's agent instead. Pick another agent for the step in
  the pipeline (or move the agent back), then retry the task. The same
  happens when the orchestrator that created the task may no longer delegate
  to that agent: let it orchestrate the agent, or pick another one.
- **Its step template is gone**: a template a pipeline uses cannot be
  deleted, and editing one writes a new version the pipeline does not take
  until you save it. When the pipeline's owner no longer sees a template it
  uses, the pipeline is unavailable at launch and a task created with it is
  blocked at its first start, as above.
- **Its plugin is gone**: when the plugin that provides one of its steps is
  disabled or removed, a job that reaches that step waits, and its pilot and
  owner are told; it runs the step once the plugin is back, never a built-in
  step instead. Saving such a pipeline needs the plugin back.
- **A project's adjustment no longer fits it**: see below.
- **It is a project's default**: the project keeps naming it, but new work
  falls back as below until you pick another. The Pipelines page names the
  projects that use a pipeline by default, and its delete confirmation says
  they will fall back.

### A project's default pipeline

A project can name one pipeline its new tasks and series start in when nobody
names one. In the app, open the project's panel: in the **Pipelines** section,
right after **Agents**, the first row, **Default pipeline**, shows it with its steps and the agents that would
run it in this project, or **None**. **Choose** lists the pipelines your
account can use; one that cannot run in the project is disabled with the
reason, **None: follow my own default** clears it, and **Open the Pipelines
page** goes to the pipelines. From the CLI:

```bash
timon project update shop --default-pipeline careful   # an empty value clears it
```

Setting it needs **Create, update and delete projects**, a pipeline your
account can use and that can run in the project (an agent for each of its
agent types there); a mission of another project's agent cannot change it.
`code-group` cannot be a default: its single merge gathers a whole job.

Where nobody names a pipeline, the order is: what the pilot or you pick, the
project's default, your [default plan](agent-tools.md#default-plan-and-skipping-the-dialog),
then `full`. It covers a planner bloc the pilot proposed nothing for, the
**New task** form, and a task created without a pipeline (CLI, `kanban_add`,
promotion of an idea). The tasks a chain creates itself (review, merge, doc,
iterations, finishing tasks, repairs) keep their chain's pipeline. A default
that can no longer be used (deleted, not yours, an agent type left without an
agent) is skipped, never blocking: the row and the planner card say why.

### Adjust a pipeline for one project

A pipeline stays one, shared by every project of its account. A project can
still change, for itself only, the settings of its steps: the instructions,
the output contract and proofs, how a step passes and what it does to the
repository, its rounds and visits, its models and fallback, a plugin step's
settings, and who a person's step waits for and for how long. Three things are
not adjusted per project: the **arrows** between the steps, the **agent
type** that runs a step, and the pipeline's
[integration](#a-pipelines-integration), which the project's own integration
setting already covers; adding or removing a step is not an adjustment
either. For any of those, duplicate the pipeline. Built-in pipelines and a
step that writes on a remote (opening a pull request, a plugin's remote
write) are not adjusted.

Only what you change is stored, step by step; every other setting keeps
following the pipeline as it changes, and a setting goes back to the
pipeline's by removing it from the adjustment. The pipeline with the
project's adjustment on it is checked as a pipeline is (the arrows still
lead somewhere, a decision reads an enum field the step hands over, the
models exist, every agent type has an agent in that project), and a refusal
names the step and the setting.

A task of that project starts its chain on the pipeline **with** the
project's adjustment, frozen like any chain: a later change of the
adjustment or of the pipeline leaves a started chain as it was. A setting
then resolves, from weakest to strongest: the agent's own, the pipeline's
step, the project's adjustment, the series plan, the task.

When the pipeline changes so that an adjustment no longer fits it (it
removed a step the project adjusts, or a changed setting breaks a rule), the
adjustment is kept, never dropped: saving the pipeline lists the projects
concerned, and a task of such a project is blocked before it starts, with the
reason, until you fix or reset the adjustment and retry the task.

In the app, open the project's panel: in the **Pipelines** section, under
**Default pipeline**, the row **Adjustments for this project** says whether
the project's default pipeline, if it has one, runs adjusted here, and how
many of your pipelines the project adjusts; **Adjust** opens them; **Open the Pipelines page** under it goes
to the pipelines themselves, in this project. Pick a pipeline: its canvas is drawn as
the project runs it, read-only for its structure (no **+**, no arrow, no agent
type to change), and a click on a step opens its settings beside it. A setting
you change is marked **adjusted for this project**, on the step's card and in
a list at the top of the step, each line saying what the pipeline has
(**Pipeline: …**) with **Reset** to follow the pipeline again for that
setting. **Save** stores only what differs; **Follow the pipeline again**
removes the whole adjustment. Without both rights below, the screen reads
only.

To read a pipeline as a project adjusted it, run
`timon task pipeline get <id> --project <slug>`, or ask an agent
(`kanban_pipeline_get` with `project`): you get the adjustment, why it no
longer fits when it does not, and the steps the project's chains start
from. Changing an adjustment needs **Create, update and delete Kanban
pipelines** and **Create, update and delete projects**; an agent reads adjustments but never
writes one.

### Who can see and change a pipeline

A pipeline belongs to the account that created it. An account that reads every
user's Kanban tasks sees every pipeline, but only its owner or a superadmin
changes it. Reading pipelines needs **Read the Kanban**; creating, changing,
duplicating and deleting one needs **Create, update and delete Kanban
pipelines** (`kanban-pipelines:manage`), which a superadmin holds and which you
can give through a role. Your own `timon` CLI on the machine that runs Timon
holds it, so `timon task pipeline create` works for you as it is. An agent
never writes a pipeline: inside a mission, every write is refused, whatever the
account that started it holds; it proposes one instead, which a person creates
from a card ([An agent proposes a pipeline or a
step](#an-agent-proposes-a-pipeline-or-a-step)). Step templates follow the same rules. Approving a step stays a person's decision
([Wait for your approval](#wait-for-your-approval)).

## Task returns in the chat

When tasks finish, their returns reach the orchestrator that launched them. In its chat, each return is its own message, under the name and picture of the agent that did the work (the coder, the reviewer, the merger…), at the time it finished. Messages Timon writes itself, with no agent behind them, appear under your main agent.

Each return is a card:

- the task title, its type, and its outcome: **Done**, **Blocked**, and for a review **Approved** or **Changes requested**;
- the merge commit and the TO DO ideas the task closed or moved;
- the agent's summary, when it gave one;
- why the task is blocked, or what the review found when it asks for changes: these call for a decision, so they stay visible.

Everything written for the orchestrator (task id, full comment, review JSON) sits behind **Details**. The orchestrator still receives all the returns of a batch together, in one message, once the reviews and merges that follow its coding tasks are done too.

Returns go to the orchestrator of the task's series, and so does the alert of a task blocked before any agent started it (a branch that already exists, for example), even when another orchestrator is your main agent. A task an orchestrator creates with `kanban_add`, or with `timon task create` from its own terminal, belongs to its series. A task created otherwise (from the board, or by a raw call to the API) belongs to none: its returns go to the project's orchestrator, or to your main agent when the project has none, and its reviews use the project's roles instead of the series' ones. Your main agent also hears of a series task when its orchestrator is gone (mission or agent deleted); the message then says who piloted the series, so that it does not take another orchestrator's work for its own. An agent a project role pins to a task type (`timon project set-role`) is never taken for the project's orchestrator, and an agent created without a role is an orchestrator: give a coder or a reviewer its role with `timon agent create|update --role`. To attach such a task to a series, with the reviews, merge and documentation tasks of its chain, run `timon task attach TASK_ID --series SERIES_ID` (the series id, or the id of the orchestrator mission piloting it; `--series current` from inside that mission), or ask the orchestrator to use `kanban_attach_series`.


## When a task keeps failing

A task whose mission stops before the agent closed it (crash, timeout, process killed) is retried on its own up to three times, a few minutes apart. After that it stays **Blocked**, and its reason shows the last error the CLI reported, for example a missing sign-in or a CLI that cannot be found, and ends by saying that automatic retries are over and how to restart the task. A restart of Timon within a day of the block retries the task once more, since a restart often removes the cause; this stops after six failures in all.

An agent that ends its turn with its task still open is asked twice whether it is finished. If it still leaves the task open and then stays idle until Timon stops it, the task is not retried: it is closed as **Done** with a comment saying the agent reported nothing, and a review closed that way has no verdict, so it is blocked for you or the orchestrator to decide. This close does not count as a failure. Only Timon's own stop of an idle agent counts: if you stop the mission yourself, stop its agent or project, or reload the agent's configuration, the task follows the usual path.

An agent can no longer restart such a task as it is: it has to change its agent, backend or model in the same update (clearing a backend or model the task was pinned to counts, the project's default then applies), and its restart waits a few minutes. After six failures, only you can restart it, by setting it back to Pending from the Kanban or with `timon task update <id> --status PENDING` in a terminal. Your restart starts at once and gives the task a fresh set of retries. Fix the cause shown in the reason first: restarting a task without changing anything gives the same failure.

A task blocked by a usage limit waits for the quota to reopen, and restarts on its own after that. To run it now instead, run `timon task retry TASK_ID` (agents: `kanban_retry`): the task goes back to Pending at once, the wait is cleared, and it keeps its place in its chain (review round, series, branch and worktree). Add `--agent NAME` to run it on another agent, or `--backend NAME --model SLUG` (both, taken from `timon backends`) to run it on another backend. Only a Blocked task can be retried; any other status is refused. A retry from an agent follows the same limits as a restart through `timon task update` (see below).

Interruptions caused by a usage limit, an account without credit or a backend that is unavailable are not counted: those tasks move to their fallback plan, or restart on their own once the backend reopens. The exception is a task whose mission keeps stopping while its backend is out of quota, with no sign of the limit in that mission's own output: after three such stops, the next ones count as ordinary failures.

Run `timon task block TASK_ID --reason "…"` to cancel that automatic retry, even if the task already shows **Blocked**. Timon saves your reason and keeps the task blocked until you move it back to **Pending**.

## A branch merged outside Timon

When a task's branch was merged elsewhere (a pull request merged on GitHub, a merge you made by hand), no merge task records it, so the task can stay **Blocked** and the tasks that depend on it wait. Open the blocked `code` or `merge` task from the Kanban: **Merged outside Timon?** asks for the merge commit. **Mark as merged** closes the task as done with that commit, and the tasks that depend on it start; no review is started on it.

A `code` task can also be **Done** without its merge: its review or its merge never came, and its pull request was merged on GitHub. Its card then offers **merged?** among its actions: the commit you give is recorded on the task, which stays done, and the tasks that depend on it start.

From a terminal, `timon task mark-merged TASK_ID --sha SHA [--comment TEXT]` does the same for a blocked task or a done one.

A pull request merged with **squash** leaves no commit of the task's branch in the base. Timon accepts it all the same when merging the branch into the base would change nothing, that is when the base already holds everything the branch changed; a branch with a commit the squash did not carry, or whose empty history changes nothing, is still refused. The same check lets the automatic cleanup reclaim the worktree and branch of such a task.

Timon refuses a commit that your local copy of the repository has and that is not in the task's base branch. A commit it does not have yet (a pull request merged on GitHub and not fetched) is accepted and noted as not verified in the task's comment.

## A task waiting on you

When the agent of a running task asks for a permission or asks you a question, its card says **Waiting for a permission (Bash) for 3 min**, or **Waiting for an answer**, followed by the time left before the request is refused automatically (an unattended task does not wait forever). Hover the line to see whether other requests wait behind it. The task's detail shows the same line under its status. Both change as soon as a request is raised, answered or refused. The card names the tool only: the command itself, and the Allow and Deny buttons, are in the task's mission, which the card's open-mission button reaches.

`timon task get TASK_ID` and `timon status MISSION_ID` report the same wait: a `pending_permission` field in their JSON (`kind`, `tool_name`, `since`, `expires_at`, `remaining_ms`, `count`), and one readable line on stderr, so a script reading stdout is not disturbed. Agents read the same field with `kanban_get` and `mission_status`. On a running task the field is `null` when nothing waits, and also when your account can read the task but not its mission: the right to read every task does not include the right to read every mission.

`timon task list` prints the same line on stderr for each running task that waits.

The delay before an autonomous mission's Allow / Deny card is refused comes from **Delay before auto-deny** in Settings. A project can have its own: `timon project card-timeout my-app --minutes 20` (`0` never refuses, `--reset` goes back to the global setting; the same is `PUT /api/projects/:slug/card-timeout` with `{ "card_timeout_ms": … }`, which needs `projects:manage`). The project's delay applies to the tasks of that project; a form (`question`, `kanban_plan`) keeps its own longer delay, but never expires before a card of the project. The ceiling stays 80 % of **Blocked turn before reap**, whatever the project sets. A delay per role is not available yet.

## A task waiting to start

Timon holds back new tasks while the machine is busy: the one-minute load is above the threshold (`TIMON_LOAD_THRESHOLD` per core, 0.9 by default), the live-mission cap (`TIMON_MAX_LIVE_MISSIONS`) or the parallel-task cap (`TIMON_MAX_PARALLEL`) is reached, or the disk is almost full. A pending task that is ready to run says so on its card: **Waiting to start: machine load 9.9 > 5.4 for 7 min**, **Waiting to start: 4/4 missions running**, **Waiting to start: 8/8 tasks running** or **Waiting to start: disk almost full**. The line goes as soon as the task starts. A task that still waits for one of its dependencies does not show it: it waits for that task, not for the machine.

A project that reached its [token budget](projects.md#token-budget) holds its ready tasks the same way: **Waiting to start: project token budget reached**, with the tokens used and the budget. Its `dispatch_wait` code is `project_budget_reached`.

`timon task get TASK_ID` reports the same hold: a `dispatch_wait` field in its JSON (`code`, `reason`, `since`, and the figures: `load1` and `threshold`, or `current` and `max`), and one line on stderr. `timon task list` carries the field on every held task, and agents read it with `kanban_get` and `kanban_list`. `timon health` prints the load threshold next to the current load, and a `dispatch` line while the whole queue is held, with its reason and since when; `timon health --json` returns them as `loadThreshold` and `dispatchHold`.

## Detach a task's worktree

A pending or blocked task that has a worktree shows **Detach the worktree** in its editor. From the CLI, run `timon worktree detach TASK_ID`. Detaching removes the folder and keeps the local branch and commits. A code or merge task that runs again can reuse that branch. Timon refuses to detach while a task or mission is using the folder.

Detaching protects tracked edits and untracked files. Git-ignored files and untracked generated directories (`.grepai`, `node_modules`, `__pycache__`, `.pytest_cache`) can be removed with the folder. To discard other uncommitted changes and untracked files on a blocked task, run `timon worktree detach TASK_ID --discard` and confirm the prompt. For scripts, pass `--discard --yes` to confirm explicitly. A pending task sharing the folder also prevents discard. If `HEAD` points to a commit outside every local branch, save it on a branch before detaching.

## When Timon removes a finished task's worktree

Timon removes a task's worktree and its local branch once the task is done and its work merged, either automatically (a few minutes after the task closes) or when you run `timon worktree dispose TASK_ID`. Tracked changes and untracked files protect the folder, with the same exceptions for Git-ignored files and generated directories as for detach. The current commit must already be in the merged work, the task's base or the repository's current branch. Every task sharing the folder must be done, and Timon checks again right before Git removes it. Use `timon worktree detach TASK_ID` to free a blocked task's folder and keep its branch.

In a project that lands its jobs through pull requests, the worktrees wait for the job's pull request to be merged. When it is merged on the forge without Timon seeing it, a finished task's folder still goes once its current commit is in the remote's target branch as your last fetch left it (for example `origin/main`), with the same checks and a merge recorded in its chain; its branch is kept. `TIMON_WORKTREE_GC_REMOTE_TARGET` turns this off. A worktree kept after its task is done also loses its build cache: a `.next` folder at its root or one level down, only when Git ignores it, once every task of the worktree is done (`TIMON_WORKTREE_GC_BUILD_CACHE`).

## When the disk is almost full

When less than 3 GB is free where Timon keeps its worktrees, no task starts and no worktree is created: the tasks wait as Pending, and you get one alert. Each task adds a worktree and writes to the database, and a full disk would stop Timon itself. Once you free some space, dispatching resumes on its own and a second notification says so. Set the floor with `TIMON_DISK_MIN_FREE_MB` (in MB, 0 turns it off), for example in `timon.config.json`:

```json
{ "settings": { "TIMON_DISK_MIN_FREE_MB": 5120 } }
```

## Delete a task

Use the task’s delete action and confirm the removal. A Pending or Blocked task
can be deleted when no other work still needs it. If deletion is refused, the
board explains what to resolve first and names the tasks in the way: stop its
running mission, delete or edit the tasks that depend on it, or review and detach
its worktree. Tasks recorded as pipeline run
steps are retained for that run’s history.

Each card shows its links: **depends on N** for the tasks it waits for, and
**needed by N** for the tasks that wait for it. Click or tap a badge (or focus
it and press Enter) to list those tasks on the card; click it again to fold the
list.

A `code` task that went through the automatic review heads a **verification
chain**: its reviews and repair iterations point at it, and its card shows
**chain of N**.
Deleting it alone is refused; the board then offers to delete the whole chain at
once, with the same checks for every task in it. Agents do the same with
`kanban_delete` and `chain: true`, and the CLI with
`timon task delete <id> --chain`. If deletion reports a blocked merge task with
its own worktree, use the merge task ID shown in the error to detach it, then
retry the chain deletion from the root task ID.

A refused deletion leaves the task intact. If your session has expired, sign in
again; if Timon is unreachable, check your connection and retry.
