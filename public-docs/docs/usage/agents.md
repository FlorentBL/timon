---
title: Agents
sidebar_position: 2
---

## The views of the Agents page

**Agents** is one page with several views of the same agents. The selector at the top of the page, in the middle, lists them, each with its picto and its name; select one to switch. It stays in the same place in every view, on a computer and on a phone.

| View | What it shows |
|---|---|
| **Canvas** | The map of your workspaces, projects and agents. The page opens on it. |
| **Projects** | One card per project, with its agents, grouped in one section per workspace (see [Projects](projects.md)). |

The address follows the view (`/agents?view=projects`), so a view can be bookmarked, opened in a new tab or reached with the browser's back button. The top bar, the side menu and the two widget columns of the page stay in place whatever the view.

**Projects** no longer has its own entry in the side menu: open **Agents** and select **Projects**. The former address `/projects` still works and opens that view.

An account whose role may see the former **Projects** page but not the **Agents** page still has a **Projects** entry in the side menu: it opens the **Agents** page on the **Projects** view alone, without the canvas or the **+** menu.

What you had arranged on the former **Projects** page follows you once: if you had not placed the cards of the **Agents** page yet, it takes the cards of **Projects** the first time you open it, and the arrangements you had saved under a name on **Projects** join those of the **Agents** page in the appearance menu (one with the same name already there is kept instead).

The **Projects** view can be switched off on its own in **Marketplace**; a plugin can add a view of its own to the selector (see [Slots](../plugins/slots.md#special-surfaces)).

A notice card at the bottom left stacks above the canvas's arrangement buttons.

### On a phone

On a narrow screen (under 768 px), the page keeps its controls in one bar at the bottom of the screen, within reach of your thumb:

- on the left, the options button. Tap it to open one menu: **Help** first; then, on the **Canvas**, the arrangements (**Free constellation**, **Circle**, **Line**, **Org chart**, the one on screen checked; **Free constellation** goes back to the reporting graph) and the canvas controls described in [Choose a workspace](#choose-a-workspace);
- in the middle, on the **Canvas**, the workspace in force, with its colour, its name shortened to the room left. Tap it, or swipe up from it, to open the wheel of cards in a drawer from the bottom of the screen: it works as on a computer, and choosing a card filters the canvas and closes the drawer. Swipe the drawer up, or tap its handle, to open it over the whole page: it then shows one workspace card at a time, its neighbours turned back on each side; swipe sideways to go from one to the next, and use a card's arrow, its **⋯** menu or the last card to open, manage or create a workspace. Under its name and counts, a card lists the workspace's projects, the most recently active first with when each was last active (those never active come last, by name); the list scrolls when it is long, and selecting a project opens its panel. Swipe down to come back one step; tap outside the drawer, select its close button or press **Escape** (one step at a time) to close it without choosing;
- on the right, **+**, the page's actions menu, with the magnifier floating just above it: it opens [Find an agent](#find-an-agent) in a drawer across the screen.

On a phone the canvas draws smaller nodes and keeps its branches as long as on a computer, so the names of neighbouring agents stay apart and a long name is shortened to the room it has. The graph is then wider than the screen: drag to move around it. **Show all workspaces** keeps a zoom where the names stay readable, centred on the main agent, rather than shrinking everything to fit.

## Page actions

Select **+** at the bottom right or right-click the background of any Agents view to open the same menu. Use **Shift+F10** or the **Menu** key to open it with the keyboard, the arrow keys to move between actions, and **Escape** to close it. Nodes keep their own actions, and text fields keep the browser's editing menu.

From this menu you can create a task, an agent, a project or a workspace, open the organization chart, or go to the main agent's chat. Installed plugins can add actions such as importing or exporting agents. On a phone, the menu also opens the searchable agent list.

## Find an agent

Select the magnifier above **+** (on a phone, floating above the bottom bar's **+**), or press **/**, **F3**, **Ctrl+F** or **Ctrl+K** (**Cmd+F**, **Cmd+K** on a Mac) on the canvas, and type part of an agent's name, its identifier, its project or its workspace; accents and capitals do not count. The field sits at the bottom of the search and the list rises above it, following each key: the best match sits right above the field, the up arrow moves to the next one. Each row shows the agent's avatar, its name, its identifier when it differs, its project and workspace, and whether it is at work or resting. Use the arrow keys and **Enter**, or select a row: the canvas centres on the agent, rings it for a moment and opens its card. If a folded node hides the agent, it unfolds; the workspace you chose stays chosen. From the **Projects** view, the magnifier still finds an agent and the canvas opens on it; the keys there search the projects instead (see [Search, sort, layout and indications](projects.md#search-sort-layout-and-indications)). **Escape** closes the search.

## Page help

Select **?**, above the magnifier over **+** (on a phone, **Help** in the menu of the bottom bar's options button), for a short reminder of how the page works: a sketch of a workspace with its projects, their agents and a free agent, and one line each on workspaces, lead agents, project orchestrators, free agents and the main orchestrator. On the **Canvas** it also recalls the gestures: dragging an agent onto another node, right-clicking a node, the background or a workspace, and choosing a workspace from the cards at the bottom (turning them or clicking one) or folding them with their arrow. Press **Escape** or click outside to close it. Installed plugins can add their own lines.

## Browse workspaces

The **Projects** view shows one section per workspace (see [Projects grouped by workspace](projects.md#projects-grouped-by-workspace)).

If you can manage projects, use **Create workspace** in the page's **+** menu to add one. The **…** menu of a section's header lets you edit the workspace (its name, colour and lead) or delete it after confirmation. Deleting a workspace keeps its projects and agents available: its projects move to **To sort**.

## An agent's right-click menu

Right-click an agent on the **Canvas**, on a **Projects** card or on a chat card's avatar.

- **Rename…** opens a small dialog with the agent's name selected. Type the name you want to read, in any text (capitals, spaces, punctuation, emoji), and select **Confirm** or press Enter. Escape cancels. You need permission to manage agents. The dialog changes the name shown, never the [identifier](#agent-names), which it writes under the field; an empty name gives the agent its identifier back.
- **Export** downloads a ZIP of that agent when the Agent import plugin is active and your account can read the agent. You can [import the archive into another Timon](import-agents.md).
- **Show in TIMs** opens the [TIMs view](bots.md) with the agent selected, whether it belongs to a project or not.

## The canvas

The **Canvas** view draws the reporting graph: the main agent in the centre, each workspace and project lead around it, and a line from every agent to the one it reports to. A project that has agents but no orchestrator gets a dashed node of its own, in the project's colour and icon and captioned with its name and its number of agents: its agents hang from it, and it hangs from its workspace's lead (or the workspace itself, or the main agent). It is not an agent, so a click on it opens no chat; its menu folds or unfolds its agents, and an agent dropped on it joins the project. A working agent has a status ring, and the main agent has a larger, accented avatar. When two agents exchange a message, or while one works on a mission or a task another agent delegated to it, a thin glint slides along the branches from the sender to the receiver, through the agents in between: two glints for a message, one every few seconds for a delegation. The stretch it has travelled lights faintly behind it, then fades, and a thin ring opens once around the receiver when the last glint arrives. Two agents no branch joins get a gentle arc between them, drawn only while the glint passes. A folded node stands in for the agents it hides, and its ring opens when both agents are hidden behind it. The glint keeps its size and its pace on screen whatever the zoom, so a longer way takes longer. If your system asks for reduced motion, nothing moves: the branches between the two agents light faintly for a moment instead.

An agent without a project that reports to someone in a workspace belongs to that workspace: it stays bright when you focus the workspace.

The node menu lets you fold a group or reset a pinned position.

### Choose a workspace

A wheel of cards sits at the bottom of the canvas, in the middle, fanned like a hand of cards. The canvas fades out behind it, a little above the cards and down to the foot of the page, so an agent that drifts there neither shows through the cards nor can be selected between them. The canvas also fades out in each corner of the page, behind the buttons that stand there; an agent under a corner can still be clicked wherever no button covers it. Each card is a workspace: its colour, its name, its number of projects and agents, and the lead agents of its projects, one per project, the most recently active project first (**All workspaces** starts with the main agent; a workspace whose projects have no lead shows a few of its agents). **All workspaces** shows everything, and **No workspace** appears when a project or an agent belongs to none.

The card in the middle is the workspace in force: the canvas frames it, and the other workspaces stay as visible and as clickable as before. To choose another:

- turn the wheel with the mouse wheel or the trackpad, drag the cards, or swipe them on a touch screen. The wheel glides to a stop on a card and never ends: after the last card comes the first;
- select a card to bring it to the middle;
- with the keyboard, move to the wheel with **Tab**, then use the **Left** and **Right** arrows; **Home** returns to the first card.

If you can manage projects, the pencil at the bottom right of a card, beside its counters, opens the workspace (name, colour, lead, deletion after confirmation), and the **+** card creates a workspace.

The round arrow above the wheel, in the accent colour, lowers the cards until only their tops show at the bottom of the canvas, like tabs, with the workspace in force in the middle; select the arrow again to raise them; the canvas fades out behind the tops only. Lowered, the cards still turn and can still be selected; raise them to reach a card's pencil. On a touch screen, swipe down on the wheel to lower it and up to raise it; a sideways swipe turns it as before. Timon remembers whether the wheel is lowered in this browser. On a phone the wheel opens in a drawer instead (see [On a phone](#on-a-phone)). On a narrow page the wheel moves above the arrangement buttons. If your system asks for reduced motion, the wheel moves card by card, without gliding.

Three buttons at the top right of the canvas (on a phone, entries of the bottom bar's options menu) move the camera and the folds without changing the workspace in force: **Fold every project's sub-agents** (a folding list) folds every agent that has sub-agents, or **Unfold** (a branching list) opens them all once they are all folded; **Show all workspaces** (an empty frame) fits every workspace on screen; **Recentre on the current workspace** (a frame around a point) frames the workspace in force again, and is unavailable while **All workspaces** is chosen. Rest the pointer on a button to read its name.

Timon remembers the workspace you chose in this browser. The address names the workspace in force (`/agents?view=canvas&workspace=…`) and follows the wheel, so a link to it opens the canvas on that workspace.

A plugin can replace the wheel with a selector of its own (see [Slots](../plugins/slots.md#special-surfaces)).

### Arrange the canvas

Buttons at the bottom left of the canvas (on a phone, entries of the bottom bar's options menu) lay the workspaces out another way. Each workspace keeps its own agents around it, as on the reporting graph:

- **Free constellation** is the reporting graph itself, where the agents move freely. It is the canvas you start on, and the way back from any other arrangement.
- **Circle** sets the workspaces on a ring, in the order of the wheel's cards, the first one at the top. The main agent stands in the middle with the agents that belong to no workspace; if the main agent belongs to a workspace, it stays with it and the agents without a workspace take the last place on the ring. The ring, a halo of fine, sharp threads of light in the theme's colour that moves slowly (still when your system asks for less motion), is drawn under the agents, and each one keeps its spot on it. You can still drag an agent or a whole workspace, to drop it on another node (an agent on a project, a project on a workspace) or just to move it about: when you let go, it glides back to its spot. When you unfold agents and the room runs out, the ring grows and the view follows.
- **Line** sets the workspaces side by side on one line, from left to right in the order of the wheel's cards. The main agent comes first when it belongs to no workspace; the agents without a workspace come last otherwise.
- **Org chart** sets the agents from top to bottom, one level per rank: whoever reports to nobody on the first level, each agent one level below the one it reports to, the workspaces side by side in the order of the wheel's cards. Its lines are drawn at right angles, like a company's chart: down from under the manager's name, across on one bar shared by all its reports, down onto each report; a report right under its manager gets a single vertical line. The turns are slightly rounded, and a stretch several reports share is drawn once, at the same weight as the branches; it takes their workspace's colour when they share one, a neutral colour otherwise, and stays visible while one of them is in focus. Reports you drag beside, above or into one column keep this rule: the lines that leave their manager the same way share their common stretch, drawn once. It adds no link: a workspace that reports to nobody is not drawn under the main agent.

The button of the arrangement on screen is highlighted. Select **Free constellation**, or the highlighted button again, to go back to the reporting graph. Timon remembers the arrangement in this browser for your account and the active machine. The wheel, the workspace you focus, folding, the agent card and drag and drop work the same in every arrangement (on the **Circle**, a node you let go returns to its spot), and the canvas fits the view again when you change arrangement. A node you move in an arrangement stays where you put it until you change arrangement; it does not move the positions you set on the reporting graph.

### An agent's card

Rest the pointer on an agent to open its card, at the top right of the agent; near an edge of the window or a widget rail it opens on the left or below instead, and it never covers the agent. It follows the agent when you zoom or move the canvas. The card shows the agent's face with its status ring, its name and identifier, its project and workspace, what it is doing (**Idle**, or **Working on** and the mission), its role, backend and model.

- **Model**: choose another model for the agent on the spot. If the agent is working, Timon asks first, because the change stops its current run; it carries on with the new model at its next turn.
- **Open chat** and **Full settings** (the agent editor) are the two buttons at the bottom of the card.

Move the pointer onto the card to use it: it stays open while the pointer travels from the agent to the card, however slowly, and closes shortly after the pointer has left both, or with Escape. From the keyboard, Tab to an agent and press Tab again to move into its card. On a touch screen, tap an agent to open its card; slide a finger from it to drag it.

### Workspace colours

The links between the agents of a workspace take its colour, made lighter on the dark theme and deeper on the light theme so they stay readable. A link that crosses from one workspace to another, or from outside into a workspace (the main agent to a workspace's lead, for example), is drawn in a neutral grey. Links between agents that belong to no workspace keep the theme's accent.

Right-click a workspace to open its menu. A workspace led by an agent has no node of its own: right-click that agent and choose **Workspace *name***.

- **Change colour** and **Rename** change the workspace itself, for everyone. You need permission to manage projects.
- **Show only this workspace** chooses it and frames the canvas on it; the others stay visible. **Show all workspaces** chooses all of them again.

A workspace with no agent is drawn as a small greyed globe that turns slowly, instead of a disc. You can still drop a project's lead on it. If your system asks for reduced motion, the globe stays still.

Installed plugins may supply other styles for the canvas. When one does, a **Canvas style** menu appears beside the arrangement buttons at the bottom left (on a phone, beside the canvas controls at the top right) to switch between the reporting graph and the styles the plugins bring. Timon remembers the choice in this browser for your account and the active machine. If the chosen style is no longer available, the canvas goes back to the reporting graph.

### Attach an agent by drag and drop

1. Drag an agent toward its new place. When the pointer comes close to an agent or a workspace that can take it, a glowing round ring pulses around that target. Only one target lights up at a time, and only one that accepts the move. If your system asks for reduced motion, the ring stays still. At the same time, a soft glow in the colour of the workspace the agent would land in fades in around that workspace's central bubble (the agent that leads it, or its own node when nobody does); it fades out when you leave the target, release or cancel. It shows only during a drag, in every arrangement where you can drag an agent.
2. Release on the lit target. Timon asks you to confirm the change in a sentence:
   - on an agent: "*Agent* now reports to *manager*?";
   - with a project's lead, on another workspace: "Move *project* to another workspace: *from* → *to*?".
3. Choose **Confirm** to apply the change. The confirmation message offers **Undo**. Choose **Cancel**, or release away from any target, and the agent glides back to its place.

A project's lead carries its whole project: drop it on a workspace to move the project, not on another project. On a touch screen, slide a finger from an agent to drag it: it grows and trembles (the phone vibrates if it can) and the canvas stays still. Press and hold an agent without moving, then let go, to open its menu instead. A finger that starts on the background pans the canvas, and two fingers zoom it, even if one of them started on an agent.

Dragging a group (an agent with its sub-agents, or a workspace) pushes the groups it runs into out of its way, and they push the next ones in turn. When you release a top-level group in the open, it stays where you put it and the groups it pushed keep their new places, a group you had placed by hand included. Anything else you release goes back under its manager, and the pushed groups return to their places.

## Create a worker

Open **Agents**, select **+**, choose **New agent** and set:

- A name, in any text, and a focused system prompt describing the work. The [identifier](#agent-names) is taken from the name (`Ada Lovelace` gives `Ada-Lovelace`, then `Ada-Lovelace-2` if it is taken); select **Change** beside **Technical identifier** to type another one.
- An existing absolute working directory on the daemon's machine.
- A project, if this agent belongs to one.
- A backend and model from the available catalogue.
- The permission mode, skills and MCP servers needed for the task.

Save, open the agent's chat and start with a small request. An agent configuration is reusable; creating it does not itself complete a mission.

The agents Timon creates for you (the main agent at installation, the teammates it recruits during setup, the coder, reviewer or merger a project's tasks need) get a backend but no model: each mission starts on that backend's default model, so they move to a newer model when the provider's default changes. Pick a model in the **LLM** tab to pin one.

For the CLI equivalent, prepare a plain-text prompt file and replace the example path with your project:

```bash
timon agent create project.writer --cwd /path/to/project --prompt-file writer.md
timon list
timon spawn project.writer "Summarize the README in this project."
```

## The agent editor

Open an agent's editor by selecting its avatar or name in the chat, or from the node menu of the Agents graph. Its tabs:

| Tab | What you set |
|---|---|
| **Avatar** | The face the agent shows everywhere: an emoji, an image, or its mascot (see [Change an agent's avatar](#change-an-agents-avatar)). |
| **Identity** | Name, technical identifier, colour, role, and the agent's identity docs. |
| **Orchestration** | Who it reports to, and which agents it may hand work to. Changes to that list are written by **Save**, with the rest of the form. |
| **LLM** | Backend and model, in the [model picker](missions.md#choosing-a-model), and **Thinking level**. |
| **Workspace** | Working folder, «Project tasks» and «Global context». |
| **Permissions** | Permission mode, allowed and denied tools, and the tools you always allowed from a permission card. |
| **Skills**, **MCP** | The skills and MCP servers attached to it. |
| **Injections** | What Timon hands the model when the agent starts (see below). |

The header shows the avatar and the name only; select the avatar to open the **Avatar** tab. **Save** sits at the bottom right. Closing the editor with changes you have not saved, the Orchestration selection included, asks **Discard unsaved changes?**.

**Save** keeps the agent's memory scope and denied tools when you edit other settings. In **Permissions → Denied tools**, type a tool name or pattern and press **Enter** to add it. Remove every entry and select **Save** to clear the list. To change the memory scope, use `timon agent set-scope <name> <scope>` ([CLI reference](cli-reference.md#timon-agent-set-scope-name-nonesessionagentglobal)).

### Change an agent's avatar

Open the **Avatar** tab of the agent editor, or right-click the agent's avatar in a chat card or its node in the Agents graph and choose **Change avatar** (shown only if your account may edit agents). The head shows on the left; on the right, pick one of three heads, then set it:

- **Emoji**: type or paste one, choose a quick pick, or open the full list.
- **Image**: upload a picture, then frame it (zoom, position, background). **Adjust** frames the current picture again; **Remove** takes it off.
- **Mascot**: dress the agent's meerkat — skull, fur, eyes and accessory, with a live preview and states to try. The last fur cell opens a colour picker for any colour the presets do not offer. The accessories range from work tools (magnifier, red pen, hammer, coffee mug…) to costumes and hobbies: whip, wizard, chef, crown, idea, rocket, chemist, gamer, photographer, gardener and musician. In the tab, the preview, its states and **Surprise me** stay on the left and every choice fits on the right; in the narrower first-run panel they are stacked. **Surprise me** draws a whole look. It starts from the look the agent has, or the one its role gets by default. It is the same configurator as the one the first-run setup opens. Plugins can add parts to it: a mascot pack's skulls, furs, eyes and accessories show in their own group under the pack's name, and **Surprise me** draws among them too. If you disable or remove the pack, an agent that wore one of its parts shows its role's default for that part until the pack is back.

Select **Save**. The chosen head is shown everywhere the agent appears. The settings of the two other heads are kept: switch back at any time without setting them again. A head with nothing set yet (an image mode without a picture, an empty emoji) leaves the agent's current face until you set it.

An agent whose head was never chosen keeps the face it had: its picture, else its project's logo, else its mascot, else its emoji or initial.

#### What a mascot shows

When an agent's head is its mascot, the mascot shows what the agent is doing, wherever it appears: chat cards and bubbles, the chat's header, the side rails, Multichat, the Agents graph and the Kanban cards. In a conversation, only one bubble's mascot is alive: the card waiting for your answer, otherwise the message being written or the agent's latest one; the others keep still.

| The mascot | Means |
|---|---|
| Sleeping, eyes closed | The agent has no conversation or mission running. |
| Calm, blinking, following your pointer | A conversation is open; the agent is not working on a turn. |
| Thinking (dots, a look aside) | The agent is working on a turn and writing its answer. |
| Working (focused eyes, looking down) | The agent is using a tool that changes something (editing a file, running a command). |
| Searching (eyes sweeping) | The agent is looking something up (reading, searching, listing). |
| Waiting for you (wide eyes, hopping) | The agent waits for your answer, a permission or a question. |
| Happy, briefly | The agent just finished its turn. |
| Celebrating, briefly | One of the agent's tasks was just marked done. |

Menus and long lists show the mascot's plain look, without its state. A mascot that is off screen, or whose agent is asleep, does not move. While you work in another window and Timon stays in view, mascots keep moving with fewer frames per second, to spare your computer; they move smoothly again as soon as you come back.

To keep the mascots still, turn off **Settings → Appearance → Animate mascots**: they still show their state with their eyes, without moving. If your system asks to reduce motion, mascots never move, whatever this setting says.

Mascots are drawn in 3D: a modelled plush head, lit and in relief. The 2D style draws the same characters flat, lighter for older computers: the same head shapes, ears and visor, in the fur colour you picked. To use it, choose **2D** under **Settings → Appearance → Mascot style**; the choice follows your account and applies to every mascot at once, the configurator's previews included. If your browser cannot draw in 3D (WebGL2 turned off or missing, as on some older graphics cards or with hardware acceleration disabled), mascots are drawn in 2D whatever this setting says, and the setting tells you so. In the configurator, the eyes choices always show the flat screen with its eyes; in 3D, each accessory choice shows the agent wearing it.

**Customize agent**, in the same right-click menu of a chat card, is something else: it changes the nickname and photo shown on that card only.

### Identity docs

An agent's identity is a set of Markdown files next to it: `SOUL.md` (its character and ground rules), `directives.md` (its custom directives), and any other `.md` file you add. The **Identity** tab shows them as a column of files with the Markdown rendered and an **Edit** button. Files you could add (`SOUL.md`, `charter.md`, `rules.md`, `style.md`…) are listed dimmed and created in one click. Every `.md` file of an agent is sent to the model, right after `SOUL.md`.

From a terminal, `timon agent doc list|get|put|rm <agent> [<file>]` does the same (`put` reads the content from `--file PATH` or from stdin, up to 2 MB); an agent uses the `agent_doc_list`, `agent_doc_get`, `agent_doc_put` and `agent_doc_rm` tools. An agent may change its own docs, and an orchestrator those of the agents it orchestrates, as long as they do not run with a higher permission mode than its own; any other write from an agent is refused. Changing a doc from the app or with your own account is not limited. `system-prompt.md` cannot be deleted, and the agent's settings (model, permissions, MCP servers) are not docs: they change in the editor or with `timon agent update`.

The agent's role is picked in the same tab. There is no separate Role tab.

For `timon agent update`, each daemon request and any read from piped stdin have a 60-second limit. Set a different limit with `--timeout SECONDS`. Close stdin in scripts that only change settings, or pass `--prompt-file` when replacing the prompt from a file. If the daemon times out while saving, check the agent's settings before retrying. The change may already be saved.

### Changing an agent while its missions run

A change to how an agent starts (its model, permission mode, tools, skills, MCP servers, role or reasoning level) does not interrupt the missions it is running. They keep going on the settings they started with and pick the change up at their next start: a chat mission is relaunched on its own conversation just before its next message, and every new mission gets it at once. `timon agent update` prints how many running missions it left alone, and the `agent_update` tool and the save in the app say the same.

Add `--restart-missions` (the `restart_missions` field of `agent_update`) to restart the running missions now. Each resumes its conversation, but a turn in progress is lost, so use it when the change must reach a mission immediately, for instance a tool you want it to stop using.

### Thinking level

The **LLM** tab has a **Thinking level** slider over the levels the chosen model supports; the choice is saved with the agent. A higher level makes the model think longer before it answers: slower, and it uses more of your subscription. The same slider sits next to the model name in the chat bar, for an agent pinned to a full model version such as `claude-opus-5-5`. A model with no levels shows no slider. With opencode the levels come from opencode itself, model by model, so the slider appears for the models that have some and the chosen level is applied when the mission starts. With Codex the models and their levels follow your Codex account, read from the cache the Codex CLI keeps (`~/.codex/models_cache.json`): the models your account offers, newest first, with its recommended model as the default, and none it has retired (a model you added by hand stays). Timon asks the Codex CLI for its list on its own (`codex debug models`, about every 30 minutes while the catalogue is in use), which also refreshes that cache, so a new model appears without you running `codex` yourself. Signed in with an API key, the list is the one bundled with your Codex CLI. If the CLI cannot answer, Timon keeps the last list it had, and its built-in list when it never had one. A model of a provider you added shows the control that fits it: a level slider, **low / medium / high** budget steps for a model set by a token budget, or **off / on** for a model with a thinking switch (see [Add a provider](./add-a-provider.md#thinking-setting-of-each-model)).

### Extra folders

An agent works in its working folder. When it also needs other folders, a librarian that reads several projects, or an agent that keeps its notes in a second folder, add them in the **Workspace** tab, under **Extra folders**: **Add a folder** asks for the folder and its access, **Read only** or **Read and write**. Each folder shows its name and access; its **…** menu shows the full path, copies it, changes the access or removes the folder. A project's settings list the extra folders of all its agents, under **Agent folders**, where you can also give a folder to the whole project (see [Mission isolation](./mission-isolation.md#a-projects-extra-folders)).

Only a person changes these folders, or a mission whose account holds the **agents:privileged-config** permission, and never for its own agent. Timon's own folder, a folder that contains it, a whole home folder or disk, and folders of credentials (`~/.ssh`, the sign-ins of the AI CLIs…) are refused, with the reason. A change applies from the agent's next mission. From a terminal, `timon agent extra-dirs list|add|rm <agent> [<path>]` does the same (`--write` gives read and write access, `--restart` stops the agent's running processes so they pick up the new list); an agent uses the `agent_extra_dirs` tool, under the same rules. How the folders are enforced: [Mission isolation](./mission-isolation.md#an-agents-extra-folders).

### Agent names

An agent has two names: its **name** is the free text Timon shows everywhere, and its **identifier** is the name of its folder, which commands, messages between agents, tasks and triggers use. The name holds up to 64 characters on one line, with capitals, spaces, punctuation and emoji, and two agents may share one; an agent you never named shows its identifier. In a search, either one finds the agent.

The identifier is a folder name, so it follows what every system accepts as one. It can use the letters and digits of any language (Chinese, Japanese, Arabic, Hebrew, Cyrillic, accented letters…), plus `.`, `_` and `-`. It starts with a letter, a digit or `_`, does not end with `.`, and holds no space and no emoji (an agent has its own emoji field). It is limited to 80 bytes: 80 Latin letters, about 40 Cyrillic letters or 26 Chinese characters.

Names Windows reserves for its devices (`CON`, `PRN`, `AUX`, `NUL`, `COM1` to `COM9`, `LPT1` to `LPT9`, with or without an extension such as `nul.txt`) are refused on every system, so an agent can move from one machine to another. Two identifiers that differ only by case (`Foo` and `foo`), or by the way an accent is encoded, are the same agent: creating the second one, or renaming another agent to it, is refused. At first run, the name you type for your main agent is turned into an identifier that follows these rules: spaces and other characters become `-`, and letters of any language are kept.

### Rename an agent

To change the name shown, use **Rename…** in the agent's menu or the **Name** field of the **Identity** tab, or run `timon agent update <identifier> --display-name "Ada Lovelace"` (an agent uses `agent_update` with `display_name`; an empty text clears it). Nothing else moves.

To change the identifier, select **Change** beside **Technical identifier** in the **Identity** tab, or run `timon agent rename <old> <new>` (an agent uses the `agent_rename` tool). The agent keeps its folder, identity docs and memory, and its missions, tasks, routines, triggers, messages, secrets, browser profiles, project roles, reporting lines, workflows, pipelines, chat cards and multichat templates follow the new name. A trigger filter that names the agent exactly is updated, including **contains** or a plain regex such as `^name$` that spells the whole name; any other pattern or substring is left as is, and you are told which triggers to check: on screen and in `triggers_to_check` for the triggers you can see, and through a notification to each trigger's owner. The rename is refused while one of its missions is running, and when another agent already has the new name.

### Delete an agent

**Delete** in the agent editor, or **Delete agent** when you right-click its node in the Agents graph (shown only if your account may edit agents), moves the agent to the trash: its configuration, system prompt, identity docs, memory and checked skills wait there (an agent created later under the same name starts without them), and **Restore** in the confirmation toast brings it back at once. Later, restore it from **Settings › System › Backups & trash**, or with `timon agent trash list` then `timon agent trash restore <id>`; an agent uses `agent_trash_list` and `agent_trash_restore`. The main orchestrator cannot be deleted. See [Backups and the agent trash](settings.md#backups-and-the-agent-trash-system) for how long the trash keeps them.

### Duplicate an agent

Right-click an agent's avatar in a chat card, or its node in the Agents graph, and choose **Duplicate agent**. Timon asks for the name of the copy and refuses one that is already taken. The copy has the same configuration and prompt as the original; edit it afterwards like any other agent. Its memory starts empty: nothing the original learned is carried over. The copy is never the main orchestrator, does not take over a role pinned for a project, and starts with no conversation or mission of its own.

### Copy agents to another Timon

To bring one agent, a few or all of them from one Timon to another, export them on the first machine and import the archive on the second. To bring agents from Grok Bot or Hermes, and for everything the import preview lets you choose, see [Import agents](import-agents.md). To share agents with other people, as a plugin they install, export them as a [team pack](import-agents.md#export-agents-as-a-team-pack).

- **From the app**, right-click an agent and select **Export** to download its ZIP. To export several agents, choose **Export** in the **+** menu of the **Agents** page and pick the agents or **All agents**. On the other Timon, open **Import agents**, choose **Timon agent archive (.zip)** and check the preview before importing.
- **From a terminal**:

```bash
timon agent export researcher writer --out agents.zip
timon agent export --all --out all-agents.zip
timon agent import agents.zip
```

`timon agent import` shows the preview, then asks before writing anything. Pass `--yes` to import from a script; without `--yes` and without a terminal to answer in, nothing is imported. An existing file is never replaced unless you add `--force`. These commands copy agents only: `timon export` and `timon import` copy a whole installation, see [Upgrading](../installation/upgrading.md).

What is carried over: the name, the system prompt, the identity docs (`SOUL.md`, `USER.md`…), the extra directives, the agent's memory rules, its skills (text), its MCP servers, its routines (schedule and time zone, switched on or off as they were), its picture, its team, its role and project, its backend and model, and its working folder.

What stays behind: secret values, conversations, missions, logs and memory files. An MCP server comes with the **names** of its headers or variables, never their values; the preview lists the secrets to enter again in the vault. An MCP server that runs a command on the machine is not created on the other side: add it by hand if you trust it. Skills that ship with Timon are not copied, since every Timon has them.

The preview says what does not fit the other machine:

- a working folder that does not exist there (a Windows path imported on Linux, for example). The agent is created without one, and when a folder with the same last names exists under your home, the preview proposes it: **Use it** in the app, or `--accept-cwd` with `timon agent import`;
- a backend or a model that is not installed there. The agent then uses the default one;
- a role, a project or a folder the account may not set. The agent is created with the defaults, and the result says so.

Imported agents are named `timon.<name>`, or `import.<name>` when agents that the import did not create already use names starting with `timon.`. Importing the same archive again updates them instead of making copies, unless you changed them by hand in the meantime. Exporting needs an account that can read agents, and importing needs one that can create them.

## Agents graph

**Agents** shows your organisation as a graph: workspaces group projects, each project's orchestrator sits at the top of its agents, and every link is a reporting line. The Company chart shows the same lines.

- **Workspaces.** Choose **Create workspace** in the action menu to create one (name, colour, optional lead agent). A workspace can exist before any project joins it. Two workspaces cannot share a name, and a name that only differs in case, accents or punctuation from another workspace's name or identifier is refused: projects are filed under their workspace's name, so such a workspace would take the other one's projects.
- **Unfold and fold.** At first only the orchestrators show. Select the **+N** badge on an agent to show its sub-agents, and select it again to fold them. The fold button at the top right of the canvas folds or unfolds every project at once. A folded agent lights up while one of the agents it hides is working. The graph remembers your choice.
- **Reorganise.** Drop an agent onto another to make it report to it, or drop a project's lead onto a workspace to move the whole project. The canvas asks you to confirm each move first (see [Attach an agent by drag and drop](#attach-an-agent-by-drag-and-drop)), and every move can be undone from its confirmation. The **Organization** panel lists the same hierarchy as a tree you can reorganise by drag and drop; a drop there applies at once.
- **Arrange.** Dragging an agent carries its sub-agents with it. A group you drag by its top agent stays where you drop it, even after a reload; right-click it and choose **Reset position** to put it back.
- **Keyboard.** Press Tab to reach a node, Enter to open its chat, and Shift+F10 or the menu key to open its menu. Its card opens after a moment: Tab moves into it, Escape closes it.
- **Node menu.** Right-click a node to open its chat, configure it, duplicate it, change who it reports to, move its project to another workspace, edit the workspace or delete the agent.
- **Reporting line in the editor.** The **Orchestration** tab of the agent editor opens on **Reports to**: the agent it reports to, or **Default:** followed by where it hangs without one (its project's lead, its project when nobody leads it, its workspace, or the top of the chart). **Change** picks another agent or **Back to the default line**. When the agent reports to an agent outside its project, the tab warns that it shows in that agent's group instead of its project's. Moving an agent to another project, or making it an orchestrator, drops a reporting line that points outside its new project, whether you do it from the canvas, the editor, the CLI or an agent's tools.

## See what an agent is given at start

An agent that drifts is often following an instruction you forgot it had. Add the **Agent injections** widget from the widget palette, pick the agent, and it lists everything Timon injects when that agent starts, numbered in the order it hands it to the model:

1. the Timon preamble and the description of the agent's LLM backend;
2. your [global instructions](settings.md), when you wrote some;
3. `SOUL.md`, the other identity docs, the role, then the agent's custom directives;
4. `system-prompt.md`, then the skills — imported ones whole, then the catalogue, one line per skill (each entry is badged **imported** or **catalogue**, with where it comes from);
5. the memory: the global digest, the curated rules that apply to the project, the role and the agent, then the recent pitfalls.

The stable text comes first and what is recalled for each mission comes last, so a memory that differs from one mission to the next never breaks the identical start of the prompt.

Codex has no separate system prompt: all of this travels in the first message of the conversation. A follow-up message in the same mission carries only the lines that changed since (a newly recalled memory rule, a new permission mode), and the whole set again when most of it changed or after Codex compacted the conversation.

The project's `AGENTS.md` and `CLAUDE.md`, when they exist in the working folder, are listed last, unnumbered, and marked **may be read by the CLI**. Timon does not inject them: whether the backend reads them, and where they land in the prompt, is up to that CLI and differs from one backend to the next. They are candidates, not part of the order above, and are read-only here. Files a CLI reads elsewhere (your home folder, parent folders, imports) are not listed.

Select a row to read it. Items you can change carry an **editable** badge: **Edit** opens an editor and **Save** writes to the real source (the agent's file, its directives, the role, the memory rule or the skill), then the list is read again. Editing a role changes it for every agent that has it. Preamble, backend description and digest are written by Timon and cannot be edited.

### Removing or rewriting a memory rule

A new mission normally picks up the agent's previous conversation, and that conversation still holds every rule the agent was given. So when you remove a memory rule (`timon memory rule rm`, the `memory_rule_rm` tool, or a plugin), or change its text, who it applies to, or switch it off, and when the memory curation rewords, replaces, merges or archives a rule on its own, every agent the rule could have reached starts a **fresh conversation** at its next mission: the agent itself for an agent rule, the agents of the project or the role, every agent for a global rule. The command, the tool and the injections widget name those agents. A conversation still open in a chat keeps its context until it ends; start a new one if the old rule must stop at once. Changing only a rule's tier or kind does not reset anything.

A secret from the vault appears masked on this screen, and the item says what the agent receives: **masked here** means the agent gets the value in clear, **masked when sent** means it does not (a skill pasted for a backend that reaches neither the skill's folder nor Timon's tools). An item that contains a secret cannot be edited from the list, because saving the masked text would replace the real one. Next to a chat, the widget follows the open mission: its backend and model, and the skills it adds to the agent's own (a Kanban task adds `timon-task`, and `timon-worktree` when it works in a worktree), are listed as that mission received them. Elsewhere, the list shows the agent's start-up in general. Tools a task adds and the mission's own text are never part of it.

## Who can hand work to whom

An agent can start a mission for another agent, or assign it a Kanban task, only if it **orchestrates** that agent. Talking to an agent (messages) is not affected.

- The main agent and every agent with the orchestrator role can hand work to all agents.
- Any other agent can hand work to the agents that report to it, directly or through other agents. An agent nobody reports to can hand work to nobody but itself.
- Asking an agent it does not orchestrate is refused with a **403** naming both agents, the rule that decided (a list set by hand, or the reporting lines) and what would allow it.
- An agent cannot change these rights, nor move an agent it does not orchestrate, nor change its own reporting line.

### Kanban tasks stay inside their project

An agent attached to a project can change, close or delete only the Kanban tasks of that project, whether it uses its tools (`kanban_update`, `kanban_delete`, `kanban_mark_as_done`, `kanban_mark_as_failed`) or the `timon task` commands. A task of another project, or of no project, is refused with a **403** naming the agent and its project, and nothing on the task changes. Reading is not affected: `kanban_list` with `project: "*"` still lists every project.

These keep every right:

- you, from the app, and the `timon` command run from your own terminal;
- the main agent, which works across projects;
- an agent attached to no project;
- the agent piloting a series, on the tasks of that series, even in another project;
- any agent, on the task its own mission runs.

## Working agents

The **Working agents** widget shows the agents doing something right now: thinking, waiting for you, or done in the last minutes. It starts in the middle of the top bar (on a phone, in a row under it). A click on a tab opens that agent's chat.

- **Pin** an agent with the pin at the bottom right of its tab, shown when you hover the tab: its tab stays, even when the agent rests, and pinned tabs come first. Your pins are kept for your account, on every device.
- **Reorder the pinned tabs** by dragging a tab along the widget: a coloured line shows where it will land. A tab that was not pinned becomes pinned where you drop it. From the keyboard, right-click a pinned tab (the menu key) and choose **Move left** or **Move right** (**Move up** / **Move down** in a column).
- **Open a chat beside the page** by dragging its tab out of the widget onto the page: the island workspace takes it where you drop it.
- **Hide** a tab with the cross at its top right; it comes back with the agent's next mission. The tab of the chat you are in never hides.

The widget is moved by its title and removed from its ⚙ menu, like any other widget. It takes the shape of where you put it: tabs side by side on the top bar, faces stacked in the side navigation (pin and hide are then in the right-click menu), a card of rows in the cockpit, a chat column or an island.

Its options (the ⚙ button in its header; on the top bar and the side navigation, rest the pointer on the widget for two seconds to show it):

| Option | What it does |
| --- | --- |
| **Show: Agents at work / All agents** | Every agent you have, at rest too, instead of only the ones at work |
| **Orchestrators only** | Only your main orchestrator, always shown, and the projects' orchestrators while they work |
| **Group by project** | One tab per project, with its agents' most urgent state and how many are at work (thinking or waiting for you); a click opens the chat of the project's orchestrator, and a drag out of the widget opens it in an island. The pin then holds the project: a pinned project comes first, stays even when its agents rest, and is reordered by a drag like an agent's tab. An agent that belongs to no project keeps its own tab |
| **List the project's agents on hover** | With the grouping, hovering a project's tab lists its agents at work, each one opening its chat; with none at work, no list opens |

The options and the order of your pinned tabs belong to your account, like your pins.

## The main orchestrator

One orchestrator receives what Timon says on its own: the wake recaps (a blocked task, the end of a batch) and the notifications. A fresh install starts with `_main`; renaming it during setup keeps it in that seat.

A blocked task is reported to its orchestrator once, not again after a restart. A task you block yourself from the Kanban board is not reported at all: the decision is yours, so no orchestrator is woken to act on it.

To give the seat to another orchestrator, for example one you created yourself, right-click its avatar in the chat card and choose **Set as main orchestrator**, or run `timon agent set-main <name>` in a terminal (a mission cannot run it: the choice is yours). It must have the orchestrator role, belong to no project and not be temporary; Timon says why when it is refused. The change takes effect for the next recap.

The agent that holds the seat cannot be removed: designate another orchestrator first, then remove the old one.

If no agent holds the seat — after a database restore, for example — Timon checks it at startup and whenever an agent is created, renamed, removed or changes role: when exactly one orchestrator is eligible, it takes the seat. Otherwise the seat stays empty, because choosing among several is your call: a notification **No main orchestrator** lists the eligible ones, once per empty spell, and `timon doctor` shows `main orchestrator NONE` until you designate one, which `timon agent set-main <name>` does.

If no agent holds the seat, the **Agents** page draws no main agent: agents without a manager stay at the root of the graph and of the **Organization** panel, and a warning offers each eligible orchestrator the seat with **Set … as main orchestrator**.

## Customize a role prompt

In the agent editor's **Identity** tab, next to the role, open **Manage roles** and select a built-in role. Edit its
instructions and save. The role is marked **Modified**; its identity, icon,
colour, model and permission defaults remain unchanged.

The saved prompt applies to all agents using that role in new missions.
Choose **Reset prompt** to discard the customization and restore the prompt
shipped with Timon. Roles without a customization follow prompt updates in
future releases. Built-in roles cannot be deleted.

## Choose who an agent orchestrates

In the agent editor, open the **Orchestration** tab to choose which agents this agent may hand work to (missions it starts, Kanban tasks it assigns). The tab lists only the agents it may hand work to, each with its avatar and a delete button; a search field adds another. The agents that report to it in the graph and the members of its team are tagged, and two buttons add them in one click. **All** and **None** are there too.

Until you change it, the list is inherited — the agents that report to it, or everyone for the main agent and orchestrators — and the tab says so; choose **Restore inherited** to drop your override. A list set by hand replaces the reporting lines entirely: an agent that reports to this one, now or later, is not part of it unless you add it. Only you can change it: an agent cannot edit its own list, and a refusal from Timon is shown with its reason.

## Skills and tools

Skills are `SKILL.md` instruction packages attached to an agent; [Skills](#skills) below explains how they reach it. MCP servers expose tools. Attach the ones the agent actually needs; a backend's hosted account connectors and Timon's configured MCP servers are different sources of tools.

Under **Marketplace → MCP connectors → Connected**, a server Claude Code loads from its own configuration on the machine (`~/.claude.json`, a project's `.mcp.json`, a plugin) is read-only and marked **From your local Claude setup**. Turn it off per agent from the chat sidebar.

The connectors of your claude.ai account are [blocked for every agent by default](connectors.md#connectors-of-your-claudeai-account). While they are blocked, their switches in the chat sidebar and the agent's settings stay off; once they are removed from Timon, they are not shown at all. The rest of this section applies when you allow them.

To cut every claude.ai connector for one agent, turn on **Block all account connectors** on the MCP servers card of the chat sidebar. Unlike turning connectors off one by one, it also covers a connector Timon has not discovered yet. While it is on, the connector buttons of that card stay off. The same setting is `no_account_connectors` in `agent_update` and `timon agent update --no-account-connectors true`.

From the first turn of a Kanban task, Timon blocks known claude.ai connectors unless the project role or the task requests them, or you keep one for notes. A connector you turned off for the agent stays off. These task restrictions leave the agent's regular chats unchanged.

Two advanced settings control access and approval separately.

- **Notes connector kept for task agents** (**Settings → Memory → Obsidian**) names one connector, by the identifier its page in **Marketplace → MCP connectors** shows, that every task agent and the librarian keep. It is meant for the connector that serves your notes. A connector of your claude.ai account is kept only while those are allowed.
- **MCP tools allowed without asking** (**Settings → Missions → Permissions**) lists tool names (`mcp__server__tool`, comma-separated) that any agent may call without a permission card. List read tools only: a tool that writes should stay behind a decision.

Every agent also gets Timon's own tools without any setup — the Kanban, missions, and the forms it uses to ask you a question or to plan work. [Tools Timon gives agents](agent-tools.md) lists them.

Permission behaviour depends on the backend's capabilities. Some support interactive tool approval; others receive a sandbox policy fixed when the mission starts. Read the editor's explanation for the selected backend instead of assuming every model can show the same permission dialog.

**Auto** hands each action to the AI CLI's own judge: a classifier or a reviewing model allows what is safe and asks you only when in doubt. The agent editor, the onboarding sheet, a task's permission and a role's default permission offer only the modes the selected backend can run, so **Auto** appears only for a backend whose CLI has such a judge. A new agent starts in **Auto** there, and in **Accept edits** elsewhere: it edits the files of its project without asking, and the rest follows the CLI's own limits. An agent, a task or a role saved in **Auto** on a backend without a judge shows, and runs in, **Accept edits**, and the editor says why.

A permission card names the tool the agent asks to use in your language: Timon's own tools and other MCP tools by their server and action (**Timon · Kanban Add**), with its identifier below, as allow rules and logs name it. When the call says what it does, the card adds it: the agent's own description of a shell command, otherwise a short sentence such as **Writes stats.py**. The call's full input follows.

### A command that runs a project file

When a shell command runs a file from the mission's folder, the permission card shows that file under a warning, so you approve what it contains and not only its name. It covers a script run by its path (`./run_tests.sh`), a script handed to an interpreter (`bash`, `sh`, `python`, `node`…) or to `source`, a command wrapped in `sh -c '…'`, `bash -c '…'` or `eval` (read like the outer one, three levels deep), an npm script (`npm test`, `npm run build`: its line in `package.json`, and the file it runs) and a make target (its rule in the `Makefile`). npm scripts and make targets that call one another are followed four levels deep, so `test` → `test:unit` → `node run.js` shows `run.js`. For each file the card gives its path, its size, its first 40 lines (4 KB at most; a long excerpt starts folded) and the beginning of its SHA-256 fingerprint. Timon only reads the file: it never runs it to find out what it does.

A file outside the mission's folder, a link that leads out of it, or a path only the shell can work out (a variable, `~`, a wildcard, a command nested deeper than three `sh -c`) is named on the card with the reason, and not read: check it yourself before you allow. A file larger than 32 MiB is shown by its first lines only: Timon cannot fingerprint it, so **Allow** is refused and you run the command yourself if you trust it.

If the file changes between the moment the card shows it and your **Allow**, the command does not run: the card says so and the agent is asked to request again, with a new card showing the current content. A file the command names but that is not there counts too: if it appears before your click, the command does not run, since you never saw what it holds. The same goes for an npm script missing from `package.json`.

**Allow for this session** and **Always allow** remember the command, not the content of its files: once remembered, `npm test` stays allowed when you edit a test or a script it runs. Each new card still shows the current content, and an **Allow** given to a file that changed after the card showed it is still refused.

### Allow for this session, always allow

On a Claude Code mission, and on the shell commands and file edits of Antigravity and the other agents Timon drives over ACP, a permission card offers two wider answers next to **Allow**:

- **Allow for this session** — requests it covers are allowed without a card until the mission ends. A mission that stops and is reopened later asks again.
- **Always allow** — requests it covers are allowed without a card in every mission of this agent that you run.

What an approval covers:

- a shell command: its program and subcommand, as Claude Code's own `Bash(npm test:*)` rules do. Approving `npm test -- a.ts` approves `npm test -- b.ts`, `git push origin main` approves `git push`, `docker compose up` approves `docker compose`, `python x.py` approves `python`. A line of several commands (`&&`, `;`, `|`) is allowed only when each of them is: approving `npm test` does not approve `npm test && rm -rf build`. A command that runs whatever follows it (`bash -c`, `sudo`, `xargs`, `env`…), a command substitution, a leading variable (`NODE_OPTIONS=… npm test`) or a redirection into a file is never widened: the exact command line is remembered;
- `Edit`, `Write`, `NotebookEdit`, or an agent's edit: any file in the folder of the mission's project, with any of these tools. A file outside the project is remembered alone. `Read` is remembered apart: allowing writes does not allow reads, nor the reverse;
- an MCP tool: the tool, whatever its arguments;
- `WebFetch`: the same domain — approving `docs.example.com` does not approve another site;
- any other tool: the exact same call, with the same arguments.

The **Always allow** button shows what it covers (`npm test …`); hover it to read it in full. When Timon cannot tell which file, address or command a request reaches, the card offers **Allow** alone. Approvals you gave before this rule keep covering the exact request they were given for.

An approval belongs to you and to that agent: it does not open the agent's missions run by another user, nor another agent's missions. A tool in the agent's **Denied tools** is never allowed this way, and what Claude Code refuses on its own still never reaches a card. Only the owner of the mission can give a wider answer, from their browser; an agent cannot give one to itself.

The **Permissions** tab of the agent lists your always-allowed tools and commands under **Always allowed**. The bin icon revokes one: the next request asks again. Deleting the agent removes them.

### Pre-allowed tools

An agent's **allowed tools** (`timon agent update <name> --allowed-tools …`) run without a card. A bare tool name covers every use of it: `Bash` pre-allows every shell command, `Read` every file read. A pattern narrows it: `Bash(git:*)` covers the commands that start with `git`, `Bash(npm test)` that exact command.

Claude Code, Copilot and Pi receive these rules in their own CLI. Antigravity and Hermes never see them: Timon applies the allowed and denied tools to each command and MCP tool they ask about, with the same patterns (`Bash(...)`, `PowerShell(...)`, `mcp__<server>__<tool>`, `mcp__<server>__*`). An allowed one skips the card in every mode but **Plan**; a denied one is refused before any card, in every mode, **Bypass** included, as Claude Code does ([examples](./antigravity.md)).

In **auto** mode, a Claude Code mission edits the files of its project folder, its memory folder and its extra folders with write access without asking its classifier. Claude Code ignores a rule that pre-allows every shell command (`Bash`, `Bash(*)`, `PowerShell`), since it would let every command run without its classifier ever judging it, and lets the classifier judge each command instead. A command the classifier finds doubtful then goes to Timon, which never approves it on its own: it waits for your approval on a card, and an unattended mission is refused it. In every mode but **Bypass**, Claude Code refuses the few commands forbidden on every backend (`sudo`, restarting the Timon service…). Bypass blocks no command: whoever picks it takes the risk. To keep such a rule, run the agent in **acceptEdits**, and its project role too if that role sets a mode: a Kanban task runs in its role's mode, not in the agent's, unless the task sets its own ([Which permission mode wins](#which-permission-mode-wins)). Narrow patterns such as `Bash(git:*)` keep working in auto mode. An agent that sets no permission mode starts in the default mode of Claude Code's own settings (`permissions.defaultMode` in its `settings.json`): where that is auto, the same rule is ignored, so give such an agent an explicit mode. A Kanban task can also run on another agent than the one it names (a role pinned to an agent, or a task the agent created for itself goes to the project's agent for that role): it then has that agent's allowed tools, not the named one's. Timon warns you when you save such an agent, on the **Permissions** tab of the agent editor (and in the answer of `timon agent create|update`), and once per agent in the notifications when one of its missions starts in auto mode or when its task runs on an agent without the rule.

Agents that remember approvals themselves, such as Hermes, keep doing so on their side.

### Which permission mode wins

The mode set on an agent is not always the one a mission runs in. The first of these that sets a mode wins:

1. The mode of the mission itself: the one picked with the [shield of its conversation](./missions.md#permission-mode-of-a-conversation) or given to `timon spawn --permission-mode`, and for a Kanban task the task's own permission mode.
2. For a Kanban task with no mode of its own, the mode of the [project role](./projects.md) that matches its type (`code`, `review`, `merge`…). A series can choose the backend and the model of a role, not its permission mode.
3. The agent's permission mode.
4. When nothing above sets one, the default of the agent's CLI: on Claude Code, `permissions.defaultMode` in the `settings.json` of the account or the project; on a provider that lists its modes, **auto** as described below.

`timon mission permission-mode get <mission_id>` shows the mode a mission runs in and where it comes from.

This matters for [pre-allowed tools](#pre-allowed-tools): a bare `Bash` that works for an agent set to **acceptEdits** is ignored in a task whose project role is set to **auto**.

### Auto mode needs the CLI's own judge

**Auto** hands each action to a judge built into the agent's CLI (a classifier, or a model that reviews the action), which lets the safe ones through and only sends up the doubtful ones. Timon offers it only on providers whose CLI has such a judge. Elsewhere, an agent set to **auto**, by you or before the provider stopped offering it, runs in **acceptEdits** and shows that mode: it still edits its project without asking, and is never sent to read-only for it. Agents Timon creates on such a provider (project agents seeded for a Kanban role, the first main agent) start in **acceptEdits**. The agent keeps **auto** in its settings, so it gets it back as soon as it moves to a provider that offers it.

Auto is offered on Claude Code (with a Claude model), Codex and Ollama Cloud (Codex's Auto-review, [below](#codex-auto-review), only where missions are not fenced), GitHub Copilot (assisted approval) and Qwen Code. It is not offered on Grok, Antigravity, Hermes, opencode, Pi or Kimi Code (whose own auto mode has no judge), nor on Kimi and GLM (Z.ai): they run Claude Code on models that are not Claude's, and Claude Code's Auto needs a Claude model. An agent with no permission mode set, on a provider that lists its modes, runs as if it were set to **auto**: in Auto where the provider offers it, in **acceptEdits** elsewhere, never in read-only.

Agents installed from the ACP catalogue follow the same rules. Mistral Vibe and Devin have their permission modes mapped to modes of their own; Auto is offered only for Mistral Vibe. Any other catalogue agent is held in the mode where it asks before acting (`ask` or `default`), whatever its permission mode: every edit and command then comes to Timon, which settles it by the agent's permission mode (Bypass allows it without a card, Read-only refuses edits). A catalogue agent with no such mode keeps its own, and its provider shows the **Unverified** badge.

### Permission modes on Codex, GitHub Copilot and Grok

These CLIs ask nothing during a turn, so they never show a permission card: the mode fixes their rights when the mission starts.

| Mode | Codex | GitHub Copilot | Grok |
|---|---|---|---|
| `plan` | Reads only. | Reads files and uses the Timon tools. | Reads only. |
| `auto` | Works freely in the project: writes it, runs any command, commits, uses the network. What would go beyond it goes to Codex's own reviewer, which allows it or refuses it ([below](#codex-auto-review)). Not offered where missions are fenced (Linux with Landlock, macOS): there an agent set to `auto` runs in `acceptEdits`. | Copilot's assisted approval: the project and a list of commands without a review, anything else judged by Copilot's safety review ([GitHub Copilot](github-copilot.md#auto-mode-and-assisted-approval)). | Not offered: an agent set to `auto` runs in `acceptEdits`. |
| `default`, `acceptEdits` | Works freely in the project, like `auto`; anything beyond it is refused, with no reviewer. | Writes the project, runs a fixed list of commands ([GitHub Copilot](github-copilot.md#what-agents-can-do)). | Works freely in the project: writes it and runs any command. |
| `bypassPermissions` | No limit from the CLI. | No limit from the CLI. | No limit from the CLI. |

In every mode but `bypassPermissions`, a few commands stay forbidden (`sudo`, restarting the Timon service…); Copilot and Grok block none in Bypass. [Mission isolation](mission-isolation.md) keeps writes inside the project wherever it applies (Linux with Landlock, macOS). Where missions are not fenced (Windows, or isolation turned **Off**), the CLI's own options are the only limit: Codex keeps its own sandbox to the project (on Windows that sandbox refuses `git commit` outside `bypassPermissions`), Copilot its path check and, in `auto`, its safety review, but Grok in `default` or `acceptEdits` writes wherever your account can, with only the forbidden commands refused. On such a computer, keep Grok agents you do not trust in `plan`.

**Deleting with `rm -f` on Codex.** Codex treats any forced `rm` (`rm -f`, `rm -rf`) as dangerous and would ask for an approval that no mission can give. Where [mission isolation](mission-isolation.md) applies, Timon lets these commands run in `default`, `acceptEdits` and `dontAsk`: the fence keeps what they delete to the folders the mission may write to. An `rm` aimed at `/`, `/*` or your home folder (`~`) stays forbidden when that target follows the options directly (`rm -rf /`, `rm -rfv /*`, `rm -rf -- ~`). This is not a complete filter: a Codex rule reads a command word by word, so it misses the same target placed after another one (`rm -rf build /`), written another way or behind an unusual option. There the fence is the only limit. Codex still refuses forced deletions, and the agent has to delete without `-f` (`rm file`, `rm -r folder`):

- in `bypassPermissions`;
- in `default`, `acceptEdits` and `dontAsk` where missions are not fenced (Windows, or isolation turned **Off**), because a command Codex is told to allow also leaves its sandbox;
- when the command is part of a shell script, such as a `for` loop;
- for an agent whose disallowed tools include `rm` or the whole shell.

Grok has no judge Timon can use, so **Auto** is not offered for it, and a Grok agent set to Auto runs in **Accept edits**. Grok's own **Auto-review** mode is not usable in a mission: it is switched off unless you enable it in Grok's settings, it makes each reviewed action wait several seconds, and when it wants to ask you about an action, it stops the whole turn instead of refusing that one action.

#### Codex Auto-review

In `auto`, a Codex mission uses Codex's own automatic reviewer (Auto-review). When the agent needs to go beyond its project, for example to write a file elsewhere or push to a repository outside it, a reviewer model reads the request and the conversation, then allows it or refuses it. It allows what the task asked for and refuses what is risky, such as sending a file that holds secrets to a website. A refused command does not run: the agent receives the reason and carries on with the rest of its task, and the chat shows the command as declined. What stays in the project is never reviewed, nor are the calls to Timon's tools. Each reviewed action takes a few more seconds (2 to 5 in our measurements).

The reviewer only steps in where Codex's own sandbox runs, that is where missions are not fenced (Windows, or isolation turned **Off**). Where [mission isolation](mission-isolation.md) applies (Linux with Landlock, macOS), Codex runs without its sandbox inside the fence: the fence keeps writes in the project, and nothing would ever reach the reviewer. So there Timon does not offer **Auto** for Codex: an agent set to Auto, or with no mode, runs in **Accept edits**, and its editor says why. Its setting is kept: turn isolation **Off** and the agent runs in Auto again. With Ollama Cloud, which runs through the Codex CLI, the reviewer runs on the mission's own Ollama model; when it cannot give a clear answer, the action is refused, never allowed.

### Agents read this documentation

Every agent can look up this documentation without leaving Timon: the `docs_search` and `docs_read` tools of the built-in `timon` MCP server read the pages that shipped with your installed version, offline. From a terminal, `timon docs search` and `timon docs read` do the same ([Command-line interface](cli.md#read-this-documentation)). Ask an agent how to configure or extend Timon and it can quote the page it used. The same pages are published for other AI tools as Markdown: add `.md` to any page address, or start from [llms.txt](https://docs.timon-ai.com/llms.txt).

Use [Projects](projects.md) to share role defaults across a project and [Missions](missions.md) to follow the worker's output.

## Skills

A skill is a folder holding a `SKILL.md` file: a short header, then the instructions the agent follows. Timon keeps its skills in the `skills` folder of the Timon home and lists them in **Marketplace**, under the **Skills** type at the top of the page, one card per skill with what it is for and the agents that hold it. The cards are filed by origin: **Timon** (your Timon skills, imported copies and the ones shipped with Timon), **Global** (your global Claude skills), **Project** and **Plugins** (the ones a plugin brought). The page shows the first six cards of each origin and **See all** leads to the origin's own page, which holds them all; the side column (**Filters** on a narrow window) leads there too, with the number of skills in each. A skill a plugin created says **Provided by** and the plugin's name, which leads to the plugin's page. A `SKILL.md` follows the standard Agent Skills format, so the same file works in other tools; Timon adds nothing to it, and which agents receive a skill is stored by Timon, not in the file.

Select a card to open the skill's page: **Overview** shows the instructions as the agent reads them, the tools the skill asks for and where its file is, and **Agents** lists who has it.

### How a skill reaches the agent

A skill you check in the agent's **Skills** tab goes into the agent's **catalogue**: its prompt carries one line, the skill's ID and its description, and the agent reads the whole skill with the `skill_get` tool when its task calls for it (a backend without Timon's tools is told to open the skill's file instead). A long skill then costs one line until it is needed. `skill_get` shows vault values as `***`, and an agent cannot save that text back over them: change such a skill from the skill editor. A skill that needs a secret should take it from the vault, not hold it.

Next to each checked skill, **Catalogue** / **Import** picks how it reaches the agent. **Import** pastes the whole skill into every prompt: keep it for procedures the agent must always follow. Skills Timon adds to a Kanban task or a workflow step for one mission (`timon-task`, `timon-worktree`…) are always pasted whole.

An agent that runs elsewhere, with neither Timon's tools nor Timon's files (a [Hermes gateway](hermes-gateway.md), for example), has no way to read a skill later, so every skill it receives is pasted whole, **Catalogue** ones included. The whole text then leaves your machine with every prompt, like the rest of that agent's instructions, and its weight counts in the prompt. The **Skills** tab says so and shows the real weight, and **Catalogue** / **Import** cannot be changed while that backend is selected. Your choice is kept: the agent goes back to the catalogue if you move it to a backend that can read it. Text files next to a skill's `SKILL.md` are pasted with it when they fit; any file that is not sent is named under the skill, whether you checked it or inherited it.

A skill folder can hold other files next to its `SKILL.md` (a `references/` folder, scripts) that the skill's text points to. An agent on your machine opens them itself; `skill_get` lists them after the skill and reads one with its `file` argument (`timon skill get <id> --file references/api.md` in a terminal). An agent with neither Timon's tools nor Timon's files receives the text files pasted after the skill, up to 64 KB per skill, whole files only; the others (images, files past that size) are named in its prompt as files it cannot open, and the **Skills** tab lists them under the skill. Files whose name starts with a dot are never sent. `skill_get` neither lists nor reads a file with `:` or `\` in its name: rename it if the skill's text points to it.

### Attach a skill to several agents

A Timon skill can reach agents at four scopes:

| Scope | Who receives it |
| --- | --- |
| Every agent | All agents in this Timon instance |
| Project | Agents attached to the chosen project |
| Agent role | Agents with the chosen role, such as coder or reviewer, across projects |
| Agent | One named agent |

To give a skill to some agents, choose **Give to an agent** on its card or its page: **Who can use it?** lists your agents, and you tick those who may. The **Agents** tab of the page does the same with one switch per agent, saved at once. Ticking an agent that lacks a tool the skill asks for tells you so before you save. Unticking an agent that has the skill from every agent, its project or its role excludes it for that agent only.

For a whole project, a role or every agent, open **Who receives this skill**, below the list of agents. It lists the attachments by scope: choose a scope, a target and **Catalogue**, **Import** or **Exclude**, then **Add**. Each existing attachment lets you change the mode or remove it. Global attachments offer Catalogue and Import only: there is no wider scope to exclude.

The narrowest attachment decides, from widest to narrowest: every agent, project, agent role, agent. An **Exclude** attachment removes a skill inherited from a wider scope for that target. A more specific Catalogue or Import attachment can include it again. Removing an attachment reveals the choice from the wider scopes; removing an exclusion can therefore bring the skill back. Skills Timon adds specifically for a mission are always imported and cannot be removed by an exclusion.

In the agent editor's **Skills** tab, **Inherited** lists skills received from every agent, the project or the role. Click a skill to open **Who receives this skill** on its Timon copy. From the editor popup, opening it closes the editor, with a warning if you have unsaved changes. **Exclude for this agent** saves an agent-only exclusion immediately, preserving the other fields you are editing and refreshing the prompt estimate. Save a new agent before excluding a skill for it. To restore an excluded skill, open it from **Marketplace → Skills** and remove its agent exclusion.

Attachment edits and exclusions are saved immediately and apply at the **next launch** of the affected agents; they do not change instructions already sent to a running turn. Changes to the editor's checked skills and Catalogue / Import choices still require **Save**. An agent-only attachment change can interrupt that agent's running process so that its next turn starts with the new instructions. Changes for every agent, a project or a role let running processes finish. When an agent changes its own skills or settings (`skill_attach`, `skill_detach`, `agent_update`), the conversation that made the change is not interrupted: it gets the answer, finishes its turn, and runs with the change from its next turn; the agent's other running conversations restart as above.

Every change needs the `agents:manage` permission, and attaching to every agent, a project or a role needs `agents:privileged-config` as well; the controls your account cannot use are disabled, with the missing permission named. Agent-only changes need permission to manage the target agent. A refused change shows the reason and leaves the skill in place; an agent can only change the skills of an agent it orchestrates.

The same attachments can be managed from the command line or by an agent:

```bash
timon skill attach code-style --scope project --target my-app
timon skill attach release-checklist --scope role --target merger --mode import
timon skill attach code-style --scope agent --target scratch.agent --exclude
timon skill resolve my-app.coder
```

`--exclude` creates an exclusion for the chosen scope. `timon skill attachments` lists the attachments and `timon skill detach <id>` removes one; the agent tools are `skill_attach`, `skill_detach`, `skill_attachment_list` and `skill_resolve`.

### What a skill weighs

Each skill in the **Skills** tab shows what it weighs in tokens, in the mode chosen: a catalogue line is a few dozen tokens, an imported skill its whole text. A catalogue skill also shows what reading it would add (**+N if read**), paid only when the agent reads it. At the top of the tab, **Context injected at spawn** gives the whole prompt the agent would start with if you saved now: it follows the boxes, the role, the project and the system prompt, and counts skills attached to every agent, the project or the role. A checked skill that this agent excludes is named below the total and not counted. Draft fields apply on Save; **Exclude for this agent** is saved immediately and recalculates the total. The **Agent injections** widget shows the same weights for what is saved, and the cost of reading the catalogue skills apart from its total.

### Check that the agent reads it

The **Agent injections** widget shows, next to each catalogue skill, how many times the agent's missions read it over the last 30 days, out of how many missions. A read through `skill_get` counts, and so does a mission opening the skill's file by its full path. The count is a minimum: a read Timon cannot see is left out. A skill no mission was seen reading is highlighted: its description probably does not tell the agent when to reach for it, so rewrite it. If the agent's missions ran on a backend without the `skill_get` tool, the skill shows **reads not measured on this backend** instead, since their silence proves nothing. An imported skill has no counter, since its text is always there.

### Write a description that triggers

The agent decides from the description alone whether to read a catalogue skill, so the description does most of the work:

- Say what the skill does **and when to use it**, with the words a request would use: `Draft release notes from the git log. Use when asked for release notes, a changelog entry or what changed since a version.`
- Put the essential first. The catalogue keeps one line of up to 500 characters, and some tools cut long descriptions shorter.
- Write it on one line, in the `description` field of the header. Without a description, the catalogue shows the first paragraph of the instructions instead.
- Give each skill a distinct trigger: two skills with overlapping descriptions leave the agent guessing.

A procedure the agent must follow on every task, whatever the request says, belongs in **Import** rather than in the catalogue.

### Create a skill

At the top of **Marketplace → Skills**, **Create with an agent** opens a
conversation that writes the skill with you, and **Write it yourself** asks for
an ID: lowercase letters, digits, dots, underscores and hyphens; `.` and `..`
alone are not valid IDs, and an ID already used by a Timon skill is refused.
Timon creates the skill from a short template and opens its `SKILL.md` in the
editor: write the instructions, then **Save** (or Ctrl+S / Cmd+S). Saving with
no instructions is refused, and your text stays in the editor until it is
saved.

The header holds the standard fields:

```yaml
---
name: release-notes
description: Draft release notes from the git log. Use when asked for release notes or what changed since a version.
---
```

### Pre-authorise tools

A skill can pre-authorise tools in its header, with the standard
`allowed-tools` key (Timon's older `allowed_tools` spelling works too). The
agents the skill is attached to can then use those tools without asking:

```yaml
---
name: release-notes
allowed-tools: Bash(git log:*) Read
---
```

The value can be one line (entries separated by spaces or commas), a list in
brackets (`[Bash(git log:*), Read]`, on one line or several), a list with one
`- entry` per line, or a folded value (`>`). A list in brackets that never
closes pre-authorises nothing. If a header has both spellings, the skill gets
the tools of both. An agent or a plugin can write such a skill only when the
account holds `agents:privileged-config`.

### Read or edit a skill

The page of a skill renders its `SKILL.md`. Next to its main action, the icons
edit it, open it in a window and delete it; deleting asks first and names the
agents that will lose it. The window switches between the preview and the
editor with its eye and pencil buttons, shows where the file is stored (with a
button to copy the path), and belongs to the page's workspace, like a file
opened from the Files panel. Skills brought by a plugin are read-only, and so
are those shipped with Timon, except for the superadmin.

### Skills from Claude Code

**Marketplace → Skills** also lists Claude Code's own skills and commands
(`~/.claude/skills`, `~/.claude/commands`) and those of the Claude Code plugins
installed on the computer. Agents do not see them: a mission runs with its own
Claude Code configuration, not yours, so these cards are marked **Not available
in missions**. A project's skills (its `.claude/skills` folder) are different:
Claude Code reads them by itself when a Claude Code agent works in that
project, without going through Timon's catalogue. Other backends, such as
Codex, do not read that folder, and a project skill cannot be attached to an
agent.

A plugin's skill is named after its plugin, as in `code-review:review`. Timon
finds the skills in the plugin's `skills` folder and in the folders its
`.claude-plugin/plugin.json` manifest lists, including skills filed in category
folders; a listed path that leads out of the plugin's folder is ignored. When
two categories of one plugin hold a skill of the same name, the one whose
folder path comes first alphabetically is used and the other is shown as
shadowed. In a message, `/review` can stand for `code-review:review` when no
other plugin has a skill called `review`; when several do, type the full name.

To use one of them in missions, choose **Import into Timon** on its card, its page or under **Import** in the side column. Pick
the ID of the copy (the original ID by default, with a plugin's prefix joined
by a hyphen, as in `code-review-review`), then **Import**. Timon copies the
skill's folder into its own skills, where you can edit it and attach it to an
agent like any other; the original stays where it is and later changes to it
are not copied. An ID already used by a Timon skill is refused: choose another
one. From a plugin, only that skill is copied, never the plugin's hooks or MCP
servers. Links inside the folder are not copied, and a folder of more than 200
files or 10 MB is refused. A skill that pre-approves tools (`allowed-tools`)
needs the **agents:privileged-config** permission to be imported.
