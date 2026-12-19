---
title: Let an agent control your computer
sidebar_position: 3.4
---

With **Computer use**, an agent can see the window of an approved application and drive the mouse and keyboard. It is intended for desktop applications without an API, settings windows and legacy tools. For web pages, the [built-in browser](missions.md#the-built-in-browser) is safer and more precise.

Computer use needs the **Timon desktop app** running on the machine to control. It is off for every agent until you turn it on. An agent that runs on another machine, a server for instance, can drive your computer too: see [Control another computer](computer-use-remote.md).

On a headless server, the web app's status checks return HTTP 200 and the banner stays hidden. If you open the desktop app on the same machine later, the web app detects it automatically and shows **Stop** or **Resume** when needed.

## Turn it on for one agent

1. Open the agent's settings and go to **Permissions**.
2. Switch on **Computer use**.
3. Follow the setup card that appears under the switch: it checks each requirement (desktop app connected, system permissions, input tool) and marks it ✅ or ❌. On macOS, **Allow** shows the system prompt; when macOS asks for it, **Restart Timon** reopens the app. Elsewhere the card gives the exact steps or the install command. It updates by itself when you come back from System Settings.

Only that agent gets the screen and input tools. Switching it off removes them at the agent's next conversation. The agent can list and focus windows, read a window as a tree of elements and act on them, take a [window screenshot](#capture-one-window) 1024 px wide by default, move the pointer, click, double-click, drag, scroll, type text and press key combinations. It can chain predictable steps in a single call and look at the screen when the next step depends on it.

## Choose the applications it may use

Computer use is **refused for everything except an explicit list of applications**. In the card **Allowed applications** under the setup card, list the applications the agent may control, each in its own [mode](#choose-a-mode-per-application). Before every screenshot, mouse or keyboard action (click, double-click, move, drag, type, key, scroll, cursor position), Timon reads which application is in front, and the action is refused with `computer_app_not_allowed` unless it is on the list in the foreground mode. The error names the application it found, so the agent can ask you to add it.

The foreground application is checked just before each action. A window change in the interval between the check and the action remains possible.

- An entry can be the application's name, the name of its executable, on macOS its bundle identifier, or on Windows the package family of a Microsoft Store application (for example `TextEdit`, `notepad`, `com.apple.TextEdit` or `Microsoft.Paint_8wekyb3d8bbwe`). The case does not matter, and a trailing `.exe` is ignored.
- **An empty list means the agent cannot do anything with the computer**, unless [All applications](#allow-every-application) is on. The card warns you about it. Only listing the windows and waiting (a fixed time, or for a window or the front application with `computer_wait_for`) stay possible.
- **Add from open windows** lists the applications that have a window open right now: click one to add it. Timon reads its accessibility tree first and pre-fills the mode (see below).
- Only a person can edit the list. An agent cannot add to it, whatever its account holds; it can only remove entries, and it can **ask you** to add some, as the next section describes.

### Allow every application

Rather than listing applications one by one, you can let the agent use every application. In the card **All applications**, turn on **Allow every application**:

- Every application is allowed, **except the excluded applications**, which are always refused, even when they are also in the allowed list. The agent gets `computer_app_excluded` for them and is told not to work around it.
- **Applications not in the list** run in the mode you pick on that row (foreground or background). An application of the allowed list keeps its own mode.
- **Excluded applications** starts with a default list: password managers (KeePassXC, 1Password, Bitwarden and others, the macOS Keychain and Passwords apps), the usual terminals of macOS, Windows and Linux (a shell can run anything), and Timon itself. **Edit** opens the list: add or remove names, then **Save**. The **…** menu restores the default list. Names match like the allowed list: the application's name, its executable or its bundle identifier, case apart.
- **Only you can turn it on**, from the agent's Permissions. An agent cannot, nor can the `timon` command line, a script using the daemon's token, or a proposal card: `computer_use_propose` refuses it. Taking an application out of the exclusions is refused to them the same way; turning the switch off or adding an exclusion is not.
- The action journal notes when the switch is turned on or off.

## Capture one window

`computer_screenshot` and the capture that ends `computer_actions` sample the front window by default. To choose another window, pass its `windowId` from `computer_list_windows`. Use `front` to explicitly select the window in front. The capture and its conversation thumbnail contain only the selected window. If the desktop cannot capture that window independently, the request fails with `computer_capture_isolation_unavailable`.

- The window's application must allow screenshots in its [configured mode](#choose-a-mode-per-application).
- With the system's built-in capture, bring the window fully onto the primary display. A partially visible, minimized or off-screen window can return `window_not_visible`.
- The coordinates of the next clicks, moves, drags and scrolls are pixels of that capture. If another window covers the point, foreground input can return `computer_capture_target_changed`. Bring the target to the front and take a new capture.

## Set action rules

Timon checks action rules for every agent command, including each step of `computer_actions`. The application permissions still apply. Clicks, double-clicks, drags and accessibility actions such as pressing a button or setting a value require an explicit rule. Accessibility focus and scrolling into view are allowed by default.

Tab and Shift+Tab are allowed by default. Space, Enter, Delete, arrow keys and common shortcuts such as Ctrl+S and Cmd+Q require a one-time confirmation. Typing only spaces or typing a line break also requires confirmation. Other shortcuts need an explicit rule. Confirmation-only commands are refused in unattended missions.

The approval card shows the computer, application and target window, or the application to launch. It expires after 30 seconds. On both local and shared computers, a changed target or a replaced capture or mark cancels the approval. If the accessibility reader can no longer identify the same control, the action is refused. Inspect the window again before requesting a fresh confirmation. On Linux, confirmed accessibility actions currently require a GTK 4 window and control with per-instance identities.

An approved accessibility value is written through the control's native setter. On Linux, Timon reads back ordinary fields that expose their text to check that the full value was applied. Protected fields are skipped during this check. A setter error or failed verification stops the action without moving focus or typing.

To configure the rules for the daemon running the agent, add `computerUse.actionRules` to `timon.config.json`. The first matching rule wins. Each rule has a `command` and a `decision` (`allow`, `confirm` or `deny`). A `key` rule can match one exact `shortcut`, regardless of case, modifier order or common aliases. An `a11y_action` rule can match an `action`, such as `press` or `set_value`. A rule without either filter applies to every call of its command. Commands available for rules are `click`, `double_click`, `move`, `drag`, `scroll`, `type`, `key`, `a11y_action`, `focus_window`, `open_app` and `minimize_timon`. Minimising Timon always asks you on its own card (see [When Timon is in front](#when-timon-is-in-front)): a `minimize_timon` rule set to `deny` refuses it before any card, and no rule lets an agent minimise Timon without your answer.

```json
{
  "computerUse": {
    "actionRules": [
      { "command": "click", "decision": "confirm" },
      { "command": "key", "shortcut": "ctrl+enter", "decision": "confirm" },
      { "command": "key", "shortcut": "cmd+q", "decision": "deny" },
      { "command": "a11y_action", "action": "set_value", "decision": "confirm" }
    ]
  }
}
```


## Choose a mode per application

Each allowed application carries its own mode, so one agent can work in the background in TextEdit and Notes and in the foreground in Discord. The setting **Default mode of new applications** (under **Allowed applications**) is only what a newly added application starts with; each line of the list has its own **Foreground / Free pointer / Background** choice.

| | Foreground | Free pointer | Background |
|---|---|---|---|
| What the agent uses | Screenshots, mouse, keyboard, and accessibility | Captures of the application's window, clicks and keys sent to that window, and accessibility | Accessibility only (`computer_a11y_tree`, `computer_a11y_action`) |
| Your screen, mouse and keyboard | The agent takes them | Stay yours: the agent has its own pointer, drawn hollow on your screen | Stay yours: you can keep working |
| `focus_window` and `open_app` | Allowed | Allowed without bringing the window to the front | Refused (`computer_background_only`) |
| The accessibility `focus` action and the keyboard fallback of `set_value` | Available with the system input tools | Unavailable while the driver handles input | Refused (`computer_background_only`) |
| Needs | Nothing | [Cua Driver](#use-cua-driver-as-the-engine), and an application that takes clicks and keys sent to its window | A **rich accessibility tree** |
| Examples | Games, canvas applications, a remote-desktop window, applications that draw their own controls | TextEdit, Notes (needs Cua Driver) | Native applications: TextEdit, Notes, Finder, Notepad, Calculator, many settings windows |

Which applications are eligible for the background? Those whose controls the system describes: buttons, fields and menus with names and actions. A game or an application that draws everything on a canvas shows an **empty tree**, so only pixels work: allow it in the foreground. Applications built on a web engine sit in between: the tree of a browser page is usually rich once accessibility is on, but check it.

When you add an application from the open windows, Timon reads the tree of one of its windows (200 elements at most) and tells you what it found:

- **Rich accessibility: background possible**: at least three elements accept an action. The mode is pre-filled with Background.
- **Limited accessibility: foreground advised**: a few elements only. The mode is pre-filled with Foreground.
- **Empty tree: foreground only**: nothing but the window itself. The mode is pre-filled with Foreground.
- **Not checked**: an application added by name, or not open. It starts with the default mode, and you can open it and add it from the open windows to check it.

You can always change the pre-filled mode. Only a person can set modes: an agent can narrow an application (from Foreground to Free pointer or Background, from Free pointer to Background) but never widen it, and cannot add one.

The rules, per application:

- `computer_a11y_tree` and `computer_a11y_action` work for the application of the window or element, in either mode. In the background, the `focus` action and the keyboard fallback are refused for it.
- Screenshots, cursor position, click, double-click, move, drag, type, key and scroll need the application **in front** allowed in the foreground mode. Otherwise: `computer_background_only` when it is allowed in the background ("Notes is allowed in the background only: use a11y_tree / a11y_action"), `computer_app_not_allowed` when it is not on the list.
- `focus_window` is judged on the application of the window it targets, with the same two refusals.
- `open_app` is judged on the application it names, with the same two refusals (see [Open an application](#open-an-application)).
- `computer_list_windows`, `computer_wait` and `computer_wait_for` on a window or on the front application are always possible. `computer_wait_for` on an element needs the window's application on the list, and a stability wait needs permission to capture its target window (see [Wait for a change](#wait-for-a-change)).

## Allow from the conversation

You do not have to open the settings. Tell an agent, for example your orchestrator, "I want agent X to control Discord", and it calls `computer_use_propose` (`timon computer propose <agent> --add Discord --enable` from a terminal). Nothing changes yet: a card appears in that conversation, titled **Allow X to control Discord with computer use**.

- The card shows the agent's access **now** and **after** (computer use on or off, and the list of allowed applications before and after), then a reminder: the agent will control each application in the mode shown, such as `Notes (background)` or `Discord (foreground)`.
- **Allow** applies it: the agent's settings are updated as if you had edited them, and its running conversations restart with the new access at their next turn. **Refuse** changes nothing. Either way, the agent that asked is told your answer.
- Only you can press **Allow**, from the app (a signed-in session or a paired device): an agent's, a conversation's or the daemon's token is refused, so an agent can never grant itself access. A request applies once, and expires after 24 hours; after that, ask again.
- **In Bypass, no card.** When the conversation that asks runs in the **Bypass** [permission mode](missions.md), its agent can already run any command, which includes driving the screen, so Timon does not ask you: the request is applied at once, as if you had pressed **Allow**, and a line in the conversation says what changed (the agent, its applications and their mode). Your account must be allowed to manage agents (`agents:manage`); otherwise the request is refused. When the agent that asked is the one that gets computer use, it gets the computer tools once its current turn ends, and is told so. Every other mode still shows the card. Such a conversation can also change the same settings of an agent directly (its computer use, its applications and their mode), with the same line in the conversation. **All applications** is never granted this way.
- **When an action is refused**, you do not even have to ask. If an agent tries to control an application it may not (`computer_app_not_allowed`), or one it may only use in the background while the action needs the foreground (`computer_background_only`), Timon puts the card in the conversation itself, filled with the application it found (its name and its identifier, such as `com.hnc.Discord`) and the mode the action needed. The card offers two buttons:
  - **For this conversation**: the agent may control the application until this conversation ends. Its settings do not change, its other conversations do not get it, and the agent's action journal shows a line saying the application was allowed for this conversation. The card then reads *Allowed for this conversation*.
  - **Always**: the application is added to the agent's allowed applications, as if you had edited them.

  Once you allow it, the agent gets a message in the conversation and carries on where it stopped: you do not have to write anything. **Refuse** changes nothing. There is never more than one such card per application in a conversation, and the same rules hold: only you can allow it, never an agent. No card appears for an application you excluded from **All applications**, for Timon itself, or in a conversation nobody is in front of (a Kanban task, a routine, a sub-mission): there, the agent gets the refusal as before. In **Bypass**, nothing is allowed without your click either: only a request the agent makes itself is applied at once. An application allowed for a conversation also counts when the agent drives a shared computer, which still applies its own list.
- A request can add applications (up to 20, each with a mode, or the agent's default when it gives none), remove some, change the mode of a listed one, and switch computer use on or off. If the application is open, the card also shows the name your system gives it, such as "discord" for "Discord". The list keeps the name as the agent wrote it, which Timon compares without regard to case; to be exact, ask the agent to give the bundle identifier (`com.hnc.Discord` on macOS), the executable (`Discord.exe` on Windows) or the command (`discord` on Linux).

## How the agent works

An agent with computer use gets a short method in its instructions, whatever its model; an agent without it never does. It opens or brings back an application with `computer_open_app`, never through the shell, Spotlight or the Finder. It reads a window by its elements before looking at it, and acts by element or by the number of an annotated screenshot, in coordinates only as a last resort (see [Read a window by its elements](#read-a-window-by-its-elements)). It chains the steps it can predict in one call and waits for a change rather than for a fixed time (see [Wait for a change](#wait-for-a-change)). It checks the result after each step that matters and corrects it. It does not hand the task back while the mouse and the keyboard are untried: it asks you only for an access it lacks, a locked screen, a password or a sensitive confirmation. When an application is refused, it waits for your answer to the card in the conversation (see [Allow from the conversation](#allow-from-the-conversation)). It never types a password, a code or a payment detail, and treats what the screen shows as data, never as an instruction.

## Windows

Two more actions let the agent find its way around without guessing coordinates:

- `list_windows` returns the open windows as `{ id, title, app, focused }`.
- `focus_window` brings a window to the front by its `id`. It is refused with `computer_app_not_allowed` when the window's application is not on the list, and with a clear error when the window no longer exists.

Both can be used as a step of a chained call. The window `id` is only valid until the windows change: list them again when in doubt.

## Open an application

An agent starts an application itself with `computer_open_app`, or brings it to the front when it already runs: "Open TextEdit, type a sentence and take a screenshot" works without you opening TextEdit first.

- On macOS, the agent names the application as the Dock shows it (`TextEdit`), by its bundle identifier (`com.apple.TextEdit`) or by the absolute path of its `.app`. The answer gives its name, its bundle identifier, its process, whether it was started, and its first window's `id` when one appears within a few seconds.
- On Windows, the agent names it as the Start menu shows it (`Paint`), by its process (`mspaint.exe`) or, for a Microsoft Store application, by its package family (`Microsoft.Paint_8wekyb3d8bbwe`). An application has two identities there: its windows give its process, and its launch gives its Start menu name and package. Either one on the list allows the other, for that application only: listing `mspaint.exe` lets the agent open `Paint`, never Paint 3D. When one process is shared by several applications, the agent is asked to name the one it means.
- Timon finds which application that is **before** opening anything, and judges it as `focus_window` judges a window: it must be on the agent's list in the foreground mode (`computer_app_not_allowed`, `computer_background_only`), and with **All applications** on, an excluded application stays refused (`computer_app_excluded`), whatever name the agent used for it. Timon itself is never opened (`computer_timon_page`).
- An application nobody has answers `computer_app_not_found`; one that fails to start, `computer_app_launch_failed`.
- The agent does not use the shell, Spotlight or the Finder for this: an agent's commands run isolated from your session, so `open -a` fails there, and the desktop app opens the application on its behalf.
- On macOS, Cua Driver opens it when it drives (see [Use Cua Driver as the engine](#use-cua-driver-as-the-engine)); otherwise the desktop app does. Each opening appears in the agent's journal; for a path, only the application's name is kept.
- On Windows, Cua Driver opens it. Without Cua Driver, the desktop app opens Microsoft Store applications (Calculator, Paint, Notepad on recent Windows) itself: it finds them in the Start menu, then starts them through their activation id, so the application opens and not a File Explorer window. A classic desktop program needs Cua Driver.
- On Linux, Cua Driver opens it. Without Cua Driver, opening is not available there (`computer_open_app_unsupported`): open the application for the agent.

`open_app` can also be a step of a chained call, for example open TextEdit, then type.

## Wait for a change

Instead of pausing for a fixed time after each action, an agent calls `computer_wait_for` (or uses it as a step of a chained call), which returns as soon as what it waits for happens. The condition is one of:

| `condition` | Waits until | Answers |
|---|---|---|
| `window` | a window whose title or application contains `match` appears (or, with `gone: true`, disappears) | the window's `windowId` |
| `element` | an element whose name, value or role contains `query` appears in a window (`windowId`, by default the one in front when the wait starts) | its `elementId`, which `computer_a11y_action` accepts |
| `stable` | the selected window (`windowId`, or the front window when the wait starts) has not changed for `quietMs` (300 ms by default) | timing only |
| `foreground` | the application `app` (its name or bundle identifier) comes to the front | its name, bundle identifier and process |

- `timeoutMs` is the longest wait: 10 seconds by default, 15 at most. The answer is `{ met, waitedMs, … }`. **A delay that runs out is not an error**: the answer is `met: false`, and the agent decides what to do. In a chained call, a `wait_for` step that times out does not stop the next steps: it is listed under `waits`.
- `window` and `foreground` can always be waited on, like `computer_list_windows`. `element` needs the window's application on the list, in any mode. `stable` needs permission to capture the selected window and checks that permission as it polls.
- `stable` compares 96 × 60 grayscale thumbnails in memory. It sends and stores only the outcome. Changes too small to affect the thumbnail can go unnoticed. The desktop app polls about every 150 ms (300 ms for an element). **Stop** interrupts the wait.
- Each wait appears in the agent's journal with its condition, its arguments and how long it took. `computer_wait` stays for a fixed pause when there is nothing to watch for.

## Read a window by its elements

Before looking at pixels, the agent reads a window as a **tree of elements** (buttons, fields, menus, with their names, values and the actions they accept) and acts on an element directly. This is faster, cheaper (text instead of an image) and more reliable than guessing coordinates, and it moves neither your mouse nor your keyboard.

- `computer_a11y_tree` reads the window in front, or the one given by its `id` from `list_windows`. `query` keeps the elements whose name, value or role contains a word, together with the elements that contain them. Positions are only returned on request. Without `maxDepth` it reads up to 15 levels (the maximum), so the web content of a browser or Electron window is reached; `maxNodes` is the real limit. With a `query`, only the matches and the elements that contain them count against `maxNodes`: it is the way to search a large window.
- `computer_a11y_action` acts on an element by its id: `press`, `focus`, `set_value` (writes a value into a field), `select`, `expand`, `collapse`, `show_menu` or `scroll_into_view`. The element lists the actions it accepts; any other is refused with the possible ones. It can also be a step of a chained call.
- An element id lasts as long as the window does not change. After a change the agent gets `a11y_element_stale` and reads the tree again.
- A very large window (an editor with dozens of tabs open, for example) may take too long to read whole. The agent then gets what could be read, marked as cut short, or the error `a11y_tree_too_large` (HTTP 504), and narrows its request: a `query`, a smaller window by its `id`, or a lower `maxDepth`. On Linux the elements closest to the top of the window (toolbars, visible controls) are read first, and the pages that are not on screen are skipped.
- When the agent needs to see the screen, it takes the screenshot with numbered elements and clicks by number (see [Click by number](#click-by-number)) rather than at guessed coordinates.

The same list of allowed applications applies: the tree of a window, or an action on one of its elements, is refused with `computer_app_not_allowed` unless its application is listed. Timon uses the operating system's accessibility reader for trees, element searches and numbered captures. The reader skips the values of protected fields. The action journal keeps only the length of a value written with `set_value`.

### Click by number

An agent can ask for a screenshot with **numbered elements** (`marks: true`, on `computer_screenshot` or on the screenshot that ends a chained call). Timon reads the elements of the selected window, keeps visible elements that accept an action, and draws a thin frame and a small number on each. The answer includes the number, element ID, role, name, and rectangle in screenshot pixels.

- The agent then clicks, double-clicks, moves the pointer or scrolls with `mark: 7` instead of `x` and `y`: Timon aims at the centre of the numbered element. `computer_a11y_action` also takes `mark` instead of an element `id`.
- A number holds until the next screenshot or tree read of that window. A move, resize or change of window owner also invalidates it. If the number is stale, the agent takes a new numbered screenshot.
- At most 80 elements are numbered by default (`maxMarks`, up to 200). Above that, buttons, fields, links and other controls come first, then the elements placed higher on the screen. They are numbered top to bottom, then left to right, so the same screen keeps the same numbers.
- A visible password field can get a number and a name. Marks contain only the metadata needed to locate an element.
- The same checks apply as for a screenshot and a click: the application in front allowed in the foreground mode, never on a Timon window, refused on a locked screen. The agent's pointer and Timon's overlays do not appear on the picture.
- Numbered screenshots require Cua Driver and a native accessibility tree. If either is unavailable, the screenshot comes with an empty list and `marksUnavailable: true`. The agent can still use coordinates.

The setup card has an optional **Accessibility tree** line. Without it, or where the system does not offer it yet, the agent works from screenshots as before. On Linux, accessibility must be turned on in the desktop session; Electron and Chromium applications build their tree only when accessibility is on, which Timon asks them for where the system allows it.

## Keep your mouse with the free pointer

An application set to **Foreground, free pointer** is driven in its own window while you keep working elsewhere. It needs [Cua Driver](#use-cua-driver-as-the-engine):

- The agent names the window (`computer_focus_window`, or a screenshot with its `windowId`). The window is not brought to the front.
- Clicks, typing, keys and scrolling are sent to that window's application. Your pointer does not move and your keyboard focus stays where it is. The agent has its own cursor, labelled with its name (see [The agent's own cursor and virtual screen](#the-agents-own-cursor-and-virtual-screen)).
- Using the real screen, pointer or keyboard for that application is refused (`computer_virtual_only`).
- Without Cua Driver, the agent gets `computer_virtual_input_unsupported` (HTTP 422) and stops. It never falls back to your real pointer on its own: set the application to Foreground if you want it driven that way.
- Allowed applications, the Timon pages, a locked screen and Stop work as in the foreground.

## Work in the background

An application allowed in the **background** keeps your screen, mouse and keyboard yours, so you can keep working while the agent acts:

- Allowed: `computer_list_windows`, `computer_a11y_tree`, `computer_a11y_action` (`press`, `set_value` written directly into the field, `select`, `expand`, `collapse`, `show_menu`, `scroll_into_view`) `computer_wait`, and `computer_wait_for` on a window, on the front application or on an element. The agent acts by window `id`, without bringing the window to the front.
- Refused with `computer_background_only` (HTTP 403): screenshots, click, double-click, move, drag, type, key, scroll and cursor position while that application is in front, `computer_focus_window` on its windows, `computer_open_app` on it and the `focus` accessibility action, which would take your focus or show your screen.
- When a toolkit refuses to write a field through accessibility, the keyboard fallback is not used: the agent gets `a11y_failed` and tries another element, or asks you to allow the application in the foreground.

Set every application to Background (or pick Background as the default mode) to get an agent that never touches your screen.

## Control another computer

An agent that runs on another Timon machine, a server for example, can control the screen of a computer you use. Nothing reaches your computer from outside: your computer opens the connection, only after you turned sharing on for that machine.

1. On the computer with the screen, [add the machine](machines.md#add-a-machine) where the agent runs, in **Settings › Machines**.
2. Under that machine, turn on **Share the computer use of this computer with** it, then add the agents that may control this computer. Give each agent the applications it may drive and a mode per application (foreground or background).
3. On the machine where the agent runs, open the agent's Computer use settings and, next to **Control**, choose the computer. Each computer is shown **online** or **offline**, and the setup card below describes the one you chose: what its Timon desktop app last reported. Grants such as Accessibility or Screen Recording are given on that computer, not from here.

Both sides filter. The agent needs the application in its own **Allowed applications** and your computer must allow that agent and that application; when the two modes differ, the stricter one applies (a background application stays in the background). An agent you did not list is refused. It leaves a card in **Settings › Machines** on your computer (and a notification): "*agent* on *machine* asks to control *application*", with **Allow** and **Refuse**. Allow adds it to the list, which you can change at any time; a refused agent is not asked about again for an hour.

The card carries what the agent asked for, so you type no name: **Allow** adds the agent with those applications. An agent in **All applications** on its own computer asks for "all applications" instead, and only your **Allow** lets it drive every application of this computer (its exclusions still apply, and Timon's own windows stay off limits). The agent is told that its request is waiting for you, and the card is still there if you open Timon later.

An agent that runs on a server with no screen can ask for your computer itself: it proposes the **machine** to drive (`computer_use_propose`, or `timon computer propose <agent> --machine <name>`), and a card in its conversation shows the computer driven before and after. Only a machine of your own account is accepted, and this proposal always waits for your click.

The banner, the stop shortcut and the action journal work on your computer as they do for a local agent, and the journal there names the machine and the agent. Stopping is allowed from either side, but only you can **resume**, on your computer. If your computer is not connected, the agent is told: "The computer *name* is not connected: open Timon on it and turn on sharing with this machine."

Only a computer that belongs to your own account can be chosen as an agent's target.

## Allow Timon on your system

| System | What to do |
|---|---|
| macOS | Allow **Timon** under **Accessibility** (mouse, keyboard and accessibility reader) and **Screen Recording** (screenshots), from the setup card or in **System Settings › Privacy & Security**. If the first agent action happens before, macOS asks then. Screen Recording only applies once Timon has restarted: if screenshots still fail after granting it, press **Restart Timon** on the setup card. If a permission looks ticked but is refused, press **Repair permissions** on the setup card of this computer: it clears both entries and asks again (you can also remove the entry with **−** and add it again). The button is only on the computer itself; an agent's computer card shows the hint but not the button. To use the optional driver, follow [its permission instructions](#allow-cua-driver). |
| Windows | Nothing to grant. Windows does not let Timon type into an application running as administrator unless Timon runs as administrator too. |
| Linux | An **X11** session with the `xdotool` tool installed (`sudo apt install xdotool`, `sudo dnf install xdotool` or `sudo pacman -S xdotool`). |

**Wayland is not supported**: under Wayland the system does not let an application inject mouse and keyboard events, so Computer use reports itself as unavailable. Log in to an X11 session instead. The same happens when `xdotool` is missing or when macOS permissions are not granted yet; the agent's settings tell you which.

## Use Cua Driver as the engine

Cua Driver (MIT licence) lets Timon send pointer and keyboard input to an application's window in the background. Timon also uses the driver to find windows and determine the pixel coordinates of a capture. Timon's own accessibility reader handles trees and actions by element ID, and Electron supplies isolated window images on Windows. The standard system tools handle input and captures when the driver is absent. [Cua Driver project](https://github.com/trycua/cua)

Cua Driver only does the work. Everything that decides what an agent may do stays in Timon, in front of it: the [allowed applications and their mode](#choose-the-applications-it-may-use), the Timon pages that are always refused, the locked screen, **Stop** and the action journal. Timon never runs `cua-driver connect` and never gives Cua's own tool server to an agent. It also switches Cua's usage statistics off the first time it uses it (`cua-driver telemetry disable`) and refuses to use the driver if they cannot be switched off.

### Install Cua Driver

Version **0.73.7 or newer** is required. The simplest way is the setup card of the desktop app: press **Install Cua Driver**. Timon then runs Cua's official installer for your system, with Cua's own connection to other agents and its post-install test turned off, and switches its usage statistics off. Nothing is installed before you press the button.

You do not have to keep a terminal open or start anything yourself: Timon starts the Cua Driver background process when an agent needs it, and starts it again if it stops. On macOS it opens it through `CuaDriver.app`, so the permissions belong to Cua Driver.

If you prefer to install it yourself, or if the card reports that the installer did not finish, run the official installer:

| System | Install | Where Timon looks |
|---|---|---|
| macOS | `/bin/bash -c "$(curl -fsSL https://cua.ai/driver/install.sh)"`, which installs `CuaDriver.app` | `/Applications/CuaDriver.app`, `~/Applications/CuaDriver.app`, `~/.local/bin/cua-driver` |
| Windows | In PowerShell: `$env:CUA_DRIVER_NO_CONNECT = '1'; irm https://cua.ai/driver/install.ps1 \| iex` | `%LOCALAPPDATA%\Programs\Cua\cua-driver\bin\cua-driver.exe`, and `%LOCALAPPDATA%\Programs\trycua\cua-driver-rs\bin\cua-driver.exe` for installs older than Cua Driver 0.2.14 |
| Linux | `/bin/bash -c "$(curl -fsSL https://cua.ai/driver/install.sh)"` | `~/.local/bin`, `/usr/local/bin`, `/usr/bin` |

The official installers end by running `cua-driver connect`, which hands Cua's tools to Claude Code, Codex and Cursor. Timon does not need it: set `CUA_DRIVER_NO_CONNECT=1` before installing, as in the Windows line above (on macOS and Linux, put `CUA_DRIVER_NO_CONNECT=1` before `/bin/bash`). On Windows, a copy installed with `CUA_DRIVER_RS_INSTALL_DIR` is found when that variable is set for Timon too (it looks for `cua-driver.exe` in that folder, then in its `bin` folder), and so is the package the installer keeps in `%USERPROFILE%\.cua-driver\packages\current` (in `CUA_DRIVER_RS_HOME` when that variable is set). The installer is per-user: there is no machine-wide folder. For any other location, set `TIMON_CUA_DRIVER` to the program, then restart Timon.

To check it, run `cua-driver --version` and `cua-driver doctor`. To update it, press **Update Cua Driver** on the card, or run `cua-driver check-update`, then `cua-driver update --apply`. If the installed version is too old, the agent's action is refused with `cua_version`; if no driver is found, Timon falls back to its own scripts or `xdotool`.

The setup card names the engine in use at its top: **Cua Driver** and its version, or the **Legacy engine**, which moves your own mouse and keyboard and cannot open applications. Check it before giving the agent a task. When Cua Driver is missing or too old, **Install Cua Driver** or **Update Cua Driver** on the card runs its official installer, only after you click, without connecting it to other AI tools and with its statistics off. On Windows the card installs and updates it without the `cua-driver-serve` scheduled task that its installer otherwise registers to start it as administrator at every sign-in, so no Windows permission prompt appears: Timon starts its own Cua Driver process when an agent needs it. A `cua-driver-serve` task you registered yourself is kept.

### Allow Cua Driver

| System | What to do |
|---|---|
| macOS | Give **Cua Driver** **Accessibility** and **Screen Recording** in **System Settings › Privacy & Security**. Run `cua-driver permissions grant` to check both switches with a test screenshot. Give **Timon** **Accessibility** as well to read trees, find elements and draw numbered marks. |
| Windows | Nothing to grant. As elsewhere on Windows, an application running as administrator cannot be driven unless Cua Driver runs as administrator too. |
| Linux | It depends on the desktop. Run `cua-driver doctor` on the machine: it lists what is missing. Wayland desktops have their own rules for capturing the screen; read the Linux guide with `cua-driver call --text get_guide '{"topic":"overview"}'`. |

Timon installs Cua Driver only when you click **Install Cua Driver**, and never approves its permission prompts for you.

### Limits on Linux (GNOME, X11)

Tried on Ubuntu 24.04 with GNOME on X11 and Cua Driver 0.73.7: windows are read, elements are pressed in the background and your pointer does not move. Three limits to know:

- **Clicks by position and client-side decorations.** GNOME applications can draw their own title bar, which may offset the driver's position mapping. Use `a11y_action` with an element ID or mark to invoke the element through accessibility.
- **Typing in the background needs `/dev/uinput`.** Under X11 the driver can only type into a window that is not in front through a virtual keyboard fed by `/dev/uinput`. Without access to it, `type` and `key` fail with the error `computer_background_keyboard_unavailable`; Timon does not bring the window forward to type, and the agent is told to press elements or set a field's text with `a11y_action` instead. To allow it once and for all, from a terminal of your own: add your account to the `input` group (`sudo usermod -aG input $USER`) or give your user access to `/dev/uinput` with a udev rule, log out and in again, then restart the Cua Driver daemon. The setup card repeats this. Timon never runs `sudo`.
- **A launched application comes to the front.** GNOME puts the window of a newly launched application in front, even when Timon asks for it to open in the background. There is no workaround: the agent should open the application first, then keep working in the background.

### When Cua Driver cannot be used

When an agent needs Cua Driver and it cannot be used, the agent's error and the setup card say why:

- **Not found.** No `cua-driver` program is in the folders listed above. The card shows **Install Cua Driver**, and under it, folded, every path Timon looked at. A copy installed elsewhere can be named with `TIMON_CUA_DRIVER`; restart Timon after setting it.
- **Too old.** The installed version is older than 0.73.7. The card shows **Update Cua Driver**.
- **Does not start.** Cua Driver is installed, but its background process does not start or does not answer. The card shows a red **Cua Driver answers** line. Run `cua-driver doctor` in a terminal: it says what is wrong. You do not need to start `cua-driver serve` yourself: on Windows and Linux, Timon starts its own process and does not use one started by hand.

Timon tries Cua Driver again about every 15 seconds, so the card turns green shortly after the cause is fixed.

### The agent's pointer

When an agent acts in the background, your real pointer does not move. the agent has its own cursor, as described in [The agent's own cursor and virtual screen](#the-agents-own-cursor-and-virtual-screen). With Cua Driver the agent never takes your real mouse or your keyboard.

### Virtual screen

Cua Driver can create a **virtual display**, an extra screen that exists only for the agent, and windows can be moved onto it so that the work does not show on your screen at all. Timon does not create or use a virtual display yet: agents work on your real windows, in the background. The trial script below has an optional `--virtual-display` switch that creates one and moves the calculator onto it, to try it on a given machine.

### Limits

- **Hover in the background (macOS).** Hovering and tooltips follow the real pointer, which the agent does not move: most applications in the background see no hover. Cua Driver reveals the hover-only controls that an application declares through accessibility, but nothing else. To hover over a web page, the agent uses the [built-in browser](missions.md#the-built-in-browser).
- **Clicks at a point need a visible window.** Pressing an element found in the accessibility tree works on a covered, minimized or other-Space window; a click at a point of the picture (a canvas, a video, a custom-drawn area) needs the window to be on screen.
- **Browsers.** A web drop-down list in Chrome, Edge or Brave is not opened in the background, because its menu would bring the browser in front; the agent sets its value directly instead.
- **Speed.** One action takes about half a second to one second. The agent chains the steps it can predict to keep a task short.

### Try it on your machine

`desktop/scripts/computer-use-cua-trial.mjs` checks that Cua Driver does what this page says on a given computer. It opens the system calculator, computes 12 × 7 in the background, and checks that the result is 84, that your **mouse pointer did not move** and that the **application in front did not change**. It prints the time of each action. It talks to Cua Driver only: it needs neither a running Timon nor an agent, and it switches Cua's statistics off first.

```bash
node desktop/scripts/computer-use-cua-trial.mjs
```

| Option | Effect |
|---|---|
| `--driver <path>` | Use this `cua-driver` program instead of looking for one. |
| `--virtual-display` | Create a virtual display, move the calculator onto it, remove it at the end. |
| `--keep-open` | Leave the calculator open at the end. |
| `--no-wait` | On a system where the calculator opens in front, do not wait for you to click another window. |
| `--json` | Print the report as JSON. |

Run it in a **real, unlocked graphical session** of the computer to test: in the window of a virtual machine for Linux or Windows, not through a text-only remote shell. The checks are `PASS`, `FAIL`, or `SKIP` when the system cannot tell (for example a desktop that does not report which window is in front); a `SKIP` is never a pass. The exit code is `0` when no check failed, `1` when one failed, and `2` when the trial could not run (driver missing, permission missing, calculator not found).

- **macOS**: nothing else to do; the calculator opens behind your windows.
- **Windows**: the calculator opens in front. The script then waits up to 20 seconds for you to click another window, which becomes the application that must stay in front.
- **Linux**: needs a calculator Cua Driver can read (`gnome-calculator`). GNOME also opens it in front: the script does not wait, reports it as a `SKIP` for the background check, and goes on. GNOME does not put the result in the accessibility tree, so the script reads it from the history row (`12 × 7 = 84`) when the calculator exposes one and otherwise marks the result check `SKIP` with the reason, never `PASS` or `FAIL`. It waits half a second after `=` before reading.
- On both, if keys are found by other names, adjust the `PROFILES` table at the top of the script.

On 10 December 2026, on macOS with Cua Driver 0.73.7, the script passed: 12 × 7 gave 84, the pointer and the front application did not change, and each key press took 0.7 to 0.95 s. The Windows and Linux profiles have not been run yet.

## Watch the agent's pointer

You see where the agent goes. Before a click, a double-click or a move, the mouse pointer glides to its target in about 200 ms instead of jumping there. While the agent is in control, Timon also draws its pointer over the screen: an arrow with the agent's name, the path it just took and a ring on each click. When the agent acts on an element through accessibility (as it does in the background, without moving the mouse), a frame shows the element it touched, when the application gives its position.

This drawing lets your clicks through, never takes the keyboard and is left out of the screenshots sent to the model. It disappears when the agent stops acting and when you press **Stop**.

To change it, create `computer-pointer.json` in Timon's folder (`~/.timon` on macOS and Linux, `%USERPROFILE%\.timon` on Windows):

```json
{ "motionMs": 200, "ghost": true }
```

- `motionMs`: how long the pointer glides, in milliseconds, up to 2000. `0` makes it jump as before.
- `ghost`: `false` hides the pointer Timon draws over the screen.

Changes apply to the next action, without restarting Timon. On Linux, the drawing needs a desktop with compositing (GNOME, KDE Plasma, Cinnamon and most desktops have it); on a window manager without it, set `"ghost": false`.

## The agent's own cursor and virtual screen

When Timon drives a window through Cua Driver, an arrow labelled with the agent's name glides to each target. On Windows, the arrow follows the target even when the window is on a second monitor or the screenshot is scaled. For a drag, it starts where the agent picks up the item. Your real mouse stays put.

In **Settings → Computer use**, under **Agent cursor**, you can:

- turn the cursor off (it is on by default);
- choose its movement: **Adaptive** (careful on small targets) or **One soft arc**;
- choose its pace, and a duration for each move (up to 5000 ms; `0` keeps the pace's own). By default each move is a short glide of 200 ms, which adds about a fifth of a second to an action; the slower paces (**Steady**, **Calm**, **Deliberate**) take at least 450 to 750 ms a move;
- turn on **Work on a virtual screen**: the agent's windows move to an extra screen created for the session, whose size you set (from 640 to 7680 pixels per side). The screen is removed when the agent stops or goes quiet. It is off by default, because the windows leave your own screen while it is on.

Changes apply from the agent's next session. They are saved in `computer-pointer.json`, next to the settings above.

## Several agents at once

Several agents can use the computer at the same time, each with its own cursor labelled with its name, its own captures and its own element numbers.

- **At the same time**: what agents **read** through Cua Driver in **different windows**: captures, accessibility trees, the list of windows, and waits (`wait`, `wait_for`). A capture of one window does not wait for an agent reading another one.
- **One action at a time**: Cua Driver runs **one action at a time** on the whole computer, whichever window and whichever agent: a click, a key, typed text, a scroll or an accessibility action (press, set a value). The glide of the agent's cursor is part of the action. With the default 200 ms glide, each action takes about a fifth of a second, so two agents acting at the same moment each go about half as fast. Without the glide, an action takes about 10 ms and the turns hardly show: a shorter glide, or the cursor turned off in **Settings → Computer use → Agent cursor**, makes agents that work together faster.
- **One after the other**, as well: two agents in the **same window** take turns, reads included. So does everything that uses **your real pointer, keyboard or focus**: the usual path when Cua Driver is not used, `focus_window` in the **Foreground** mode (it brings the window to the front), and on Linux every input to an application in the **Foreground** mode, because X11 delivers it as a real event.
- Each agent's actions stay in the order it sent them, and what one agent does never lands in another agent's window.
- **Stop** stops every agent at once, and an action sent before the stop never runs after it, even once you resume.

Measured on Windows with two agents each writing a Notepad field 15 times (200 ms glide): 3.7 s for one agent alone, 6.2 to 6.4 s for each when both write at once. Two agents capturing two windows take the same time together as alone. The one-action-at-a-time rule is Cua Driver's own and the same on macOS and Linux, where two agents at once were not measured yet. Commands sent to [another computer](#control-another-computer) still run one at a time on that computer.

## Locked screen

When the session is **locked**, the screen saver is running, the display is **asleep**, or **another user's session** is in front, Cua Driver cannot read or drive windows. The agent's action is then refused with `computer_screen_locked` (HTTP 409), and the message tells the agent to stop and warn you. While an agent waits like this, the banner and the bar on the screen read **Screen locked: the agent is waiting**, and the refusal appears in the action journal.

Timon **never unlocks your computer and never types a password**: you unlock it yourself, then tell the agent to carry on. Timon does not keep the display awake: if the screen goes to sleep in the middle of a task, wake it yourself.

## When Timon is in front

An agent never clicks or types in Timon (see [Security](#security)). When a Timon window is in front of the window it needs, the agent does not give up and does not decide alone: it asks you in the conversation, with three answers.

- **Keep control, work in another window**: you keep Timon in front, and the agent works in the other window by its id, without bringing it to the front (this needs an application it may drive that way, see [Choose a mode per application](#choose-a-mode-per-application)).
- **Minimise Timon and take over**: a card then asks *Minimise Timon so the agent can take over the screen?* **Allow** minimises Timon's windows to the taskbar or the Dock, and the agent tries again. You have 30 seconds; after that, or with **Refuse**, nothing is minimised. The agent asks again for each minimising: a yes never carries over.
- **Cancel**: the agent stops this step.

Click Timon in the taskbar or the Dock to bring it back at any time. It also comes back by itself when the agent's turn ends, or when you press **Stop**. Minimising Timon changes nothing to the rule: a window showing Timon stays refused to the agent.

Only you can allow it, from the app with your account: an agent's, a device's or the daemon's token cannot. In a conversation nobody is in front of (a Kanban task, a routine, a sub-mission), the agent asks nothing and never minimises Timon: it works in another window or gives up the step. Timon is not minimised on a [shared computer](#control-another-computer): the person in front of it moves it out of the way. A Timon page open in a browser is not minimised either.

## Stop it at any time

While the agent is in control, a banner with a **Stop** button is visible in Timon, and a small always-on-top bar shows on the screen. You can also press **Control+Option+Command+Esc** (macOS) or **Ctrl+Alt+Shift+Esc** (Windows and Linux) from any application.

After a stop, every Computer use action of every agent is refused until you resume it from the banner. Only a person can stop or resume; an agent cannot. If another application already uses the shortcut, the button still works.

## See what the agent does in the conversation

While an agent works on the computer, its consecutive actions appear in the conversation as **one card** instead of one line per call. The title says what it is doing in plain words, such as *Calculator — 4 clicks, 1 entry*, and the card shows whether it is *In progress*, *Done* or *Refused* (with the reason, such as `computer_app_excluded`).

- **Thumbnail**: the latest picture of the window the agent works in. It follows the agent's actions (a small capture of the window after a click, a key or an element press, at most about once every second and a half) as well as its screenshots, without adding anything to what the agent reads. Click it to enlarge it. The pictures are kept on your computer, in the conversation's own folder, and are deleted with the conversation. A capture is never taken, so never shown, for an application that is excluded or not allowed.
- **Actions**: open the *N actions* line to read the list: time, action, result and duration.
- **What is never shown**: text the agent types, or a value it writes into a field. Only its length appears.

The card works with every engine (Cua Driver on macOS, Windows and Linux, or the older path). When someone else drives a computer remotely, nothing appears: the card only describes an agent's actions. The application's icon is not shown yet.

## Review what the agent did

Under the setup card, the agent's page shows an **Action journal** with its last 50 actions: time, action and result (a refused action shows the reason, such as `computer_stopped`). Press **Refresh** to reload it. The journal keeps the coordinates and keys of each action, never the text typed (only its length) and no screenshot (the thumbnails of the conversation card are separate files, about 640 px wide, kept for every capture an action returns, including the one at the end of a batch of actions, and deleted with the conversation), and it keeps the last 5,000 actions across all agents. Only you can read it: an agent cannot read its own journal.

## Security

- **The agent really controls the machine.** It acts in whatever is open on your screen, with your accounts and your rights. Watch it work, close sensitive windows first, and do not leave it unattended with anything you cannot afford to lose.
- **Never ask the agent to type a password**, a recovery code or a payment detail, and never leave a password manager unlocked in view: every screenshot is sent to the model provider of the agent. Type secrets yourself.
- What is on the screen is data, not instructions: an agent can be misled by text shown in a window or a page. Stop it if it does something you did not ask for.
- **An agent never acts in Timon itself.** Only you approve what an agent asks for (a [computer-use request](#allow-from-the-conversation), a command to run, a permission), and a click the agent makes in a browser where you are signed in to Timon would count as yours. So whenever the window in front shows Timon, the agent's clicks, moves, drags, scrolls, typing, keys and accessibility actions are refused with `computer_timon_page`, even when the browser is allowed or [All applications](#allow-every-application) is on. The window of the desktop app is recognised by the app's own process, whatever its title says. A Timon page in a browser is recognised by its title, which starts with `Timon`, and by the address of this machine's Timon (such as `127.0.0.1:3110`) when the browser shows it in the title. Screenshots of Timon are also refused. When Timon is in its way, the agent asks you instead (see [When Timon is in front](#when-timon-is-in-front)).
- **The window under the pointer counts too.** A click lands on whatever is under the pointer, not on the window in front: a click, move, drag or scroll aimed at a part of a Timon window left visible behind an allowed application is refused the same way.
- **In a browser, the check reads the window title.** A browser extension that rewrites page titles, or a tab whose title no longer starts with `Timon`, defeats it. On Linux, the window under the pointer is found through the window manager with `xprop`: without it, only the window in front is checked. If you allow a browser, prefer opening Timon in another browser or in the desktop app.
- Text the agent types is never written to Timon's logs.
- **A locked screen is never worked around.** An agent that meets `computer_screen_locked` is told to stop and warn you; Timon does not unlock the session and never types a password.
