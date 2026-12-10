# Timon Computer Use (macOS helper): protocol

`Timon Computer Use.app` (bundle id `com.timon.desktop.computer-use`, `LSUIElement`) is a persistent
process that carries the Accessibility and Screen Recording grants on its own and does the system work
of computer use: synthetic input, foreground application, windows, screen captures and the accessibility
tree. Timon talks to it over a Unix socket.

This is the contract the Node side (step 3) builds on.

## Starting it

```
timon-computer-use --socket <path> [--token-file <path>] [--idle-timeout <seconds>]
timon-computer-use --version
```

- `--socket` (required): where to listen. Any stale socket file is replaced; a path that exists and is
  not a socket is refused. At most 103 bytes (the `sun_path` limit). The file is created `0600`.
- Token: the file given by `--token-file` (must belong to the user and be `0600`, else the helper exits
  with status 2), or the `TIMON_CU_TOKEN` variable (read, then removed from the environment). At least
  16 characters. Never on the command line.
- `--idle-timeout`: seconds without a request before the helper exits by itself and removes its socket
  (default 600, `0` = never). A request in progress is never cut. SIGTERM, SIGINT, SIGHUP and the
  `quit` command also remove the socket.
- Start it with `open -n -a "Timon Computer Use.app" --args …` (or by running the executable inside the
  bundle) so that macOS attributes the grants to the helper itself.

The peer of every connection must be the same user (`getpeereid`), else the connection is dropped.

## Wire format

One JSON object per line (UTF-8, `\n`), in both directions. A request line is at most 4 MiB.

```
→ {"id": <any JSON>, "cmd": "<name>", "args": { … }}
← {"id": <same>, "ok": true,  "result": { … }}
← {"id": <same>, "ok": false, "error": {"code": "<code>", "message": "<text>"}}
```

Requests on one connection are answered in order, one at a time. Several connections may be open; input
commands are serialised across them.

### Authentication

The first request of a connection must be `auth`; any other command first gets `unauthorized` and the
connection is closed. A wrong token gets `unauthorized` and the connection is closed.

```
→ {"id": 1, "cmd": "auth", "token": "<token>"}
← {"id": 1, "ok": true, "result": {"version": "0.1.14", "protocol": 1, "pid": 4242}}
```

### Error codes

`unauthorized`, `bad_request` (not a JSON object with a `cmd`, or a number beyond ±1e9 where an integer is
expected: `sleep.ms`, `wheel` `dx`/`dy`, `count`, `n`; never a crash), `too_large`, `unknown_command`,
`invalid_args`, `invalid_key` (a key name the grammar refuses), `accessibility_denied` (input or the
accessibility tree without the Accessibility grant: the system would drop the events silently),
`screen_recording_denied`, `capture_failed`, `window_not_found`, `window_not_visible`, `a11y_element_stale`,
`a11y_tree_too_large`, `a11y_action_unsupported`, `a11y_failed`, `no_foreground`, `app_not_found`, `launch_failed`,
`screen_locked` (with `screen`, the state below), `internal`.
An error object may carry extra fields, named with the code that has them.

## Commands

### `status`

```
result: {"accessibility": bool, "screenRecording": bool, "screen": {"locked": bool, "asleep": bool, "onConsole": bool},
         "version": "…", "protocol": 1, "features": ["virtual_input"], "pid": 4242}
```

`AXIsProcessTrusted()` and `CGPreflightScreenCaptureAccess()` of the helper process. No prompt.

`features` lists what this helper does beyond protocol 1; an older helper has no `features`. `virtual_input`: `input`
takes `target` and `verify`, `screenshot` and `wait_for` take `windowOnly`, `open_app` takes `activate` (see
[Free pointer](#free-pointer)). A caller never sends these to a helper that does not list the feature: an older one
would ignore them and act on the real pointer.

`screen` is the state of the session: `locked` (`CGSSessionScreenIsLocked` of `CGSessionCopyCurrentDictionary`, or
the screen saver engine running), `asleep` (`CGDisplayIsAsleep` of the main display) and `onConsole`
(`kCGSSessionOnConsoleKey`: false after a fast user switch). While any of them stops the screen from being
usable, `input`, `screenshot`, `focus_window`, `open_app` and `wait_for` with `kind: "stable"` answer the error
`screen_locked` (with the same `screen` object) before doing anything. Reads through accessibility
(`a11y_tree`, `list_windows`, `foreground`, the other `wait_for` kinds) are not refused. The helper never
unlocks a session and never types a password.

### `keep_awake`

`args: {"on": bool, "ttlSeconds"?: 5…600}` → `result: {"held": bool}`.

`on: true` takes the `PreventUserIdleDisplaySleep` power assertion (IOPMAssertion), or renews it, and `on: false`
releases it. The assertion lets itself go after `ttlSeconds` (default 60) when nobody renews it, so a caller that
died does not keep the display lit; the process exit releases it too. It keeps the display from sleeping on idle,
and does nothing against a screen that is already locked or asleep.

### `request_permissions`

Asks the system to show its own prompts (`AXIsProcessTrustedWithOptions` with the prompt option,
`CGRequestScreenCaptureAccess`) and returns the same object as `status`, taken right after. The values
stay `false` until the person has ticked the box; Screen Recording only takes effect after the helper is
restarted.

### `input`

Exactly one of:

- `args.action`: a high-level action, optionally with `args.motion`;
- `args.steps`: the raw steps of the former JXA script, for callers that build their own.

Requires the Accessibility grant (`accessibility_denied` otherwise). Returns `{"steps": <number run>}`.
Coordinates are screen points of the global display space (origin at the top left of the primary display),
as before. Total sleeping is capped at 60 s, a single sleep at 5 s, text at 100 000 UTF-16 units.

**Actions** (same semantics as `macSteps()` in `desktop/src/computer-use-input.ts`):

| `kind` | fields | what it does |
|---|---|---|
| `move` | `x`, `y` | moves the pointer |
| `click` | `x`, `y`, `button` (`left` default, `right`, `middle`), `count` (1 default, or 2) | moves, then down/up per count with `clickState` 1, 2 and 40 ms between the presses |
| `drag` | `fromX`, `fromY`, `toX`, `toY` | left button: move, down, 60 ms, 8 `leftMouseDragged` steps of 15 ms along the line, up |
| `type` | `text` | text typed as Unicode (`CGEventKeyboardSetUnicodeString`, layout independent, modifiers cleared); `\n`, `\r`, `\r\n` are Enter and `\t` is Tab, as real key presses |
| `key` | `keys` | a combination, see below |
| `scroll` | `x`, `y`, `deltaX` (0), `deltaY` (0) | moves, then a line-unit wheel event; DOM convention in (positive = down), wheel convention out: `-round(delta)` |

`round` is JavaScript's `Math.round`.

**`motion`** (`{"fromX", "fromY", "durationMs"}`) applies to `move` and `click`: the pointer glides from
`from` to the target before the action, with the path of `computer-use-pointer.ts` (ease-out cubic,
about one step per 16 ms, at most 60 steps, no glide under 3 points; `durationMs` above 2000 is clamped).

**`target`** (`{"windowId": "<pid>:<CGWindowID>"}`, feature `virtual_input`): the events go to that window's
process only, with `CGEventPostToPid`, instead of the system's event stream. The real pointer does not move and the
person's keyboard focus stays where it is. Mouse events carry the window number in the fields "window under the
mouse pointer" (91) and "window that can handle this event" (92); a wheel event carries its location. The events
come from a private event source, so a modifier the person holds does not leak in. `motion` is ignored. A window
nobody has is `window_not_found`. **`verify`** (`true`, with `target`) looks at the target before and 180 ms after:
the value of the application's focused element (never read for a password field) and a 32-column fingerprint of the
window alone. The answer gets `effect`: `changed` (either moved; a fingerprint cell by 8 or more), `unchanged` (what
could be compared did not move) or `unknown` (nothing could be read). Neither the value nor the picture leaves the
helper; the log line says `effect=<value>` only.

**Key names**, the grammar of `parseKeys()`: parts split on `+`, trimmed, case-insensitive; a trailing
`++` is the plus key.

- modifiers: `ctrl` `control`, `alt` `option` `opt`, `shift`, `cmd` `command` `meta` `super` `win` `windows`;
- named keys: `enter` (`return`), `tab`, `escape` (`esc`), `backspace` (`bksp`), `delete` (`del`), `space`,
  `up` `down` `left` `right` (`arrowup`…), `home`, `end`, `pageup` (`pgup`, `page_up`), `pagedown` (`pgdn`,
  `page_down`), `f1`…`f12`;
- a single character: `a`-`z`, `0`-`9`, ``` ` - = [ ] ; ' , . / ``` and `+`;
- exactly one non-modifier key is required; anything else is `invalid_key`.

Modifiers are pressed in order, each with the accumulated flags (a flag alone is not a pressed key:
Spotlight and Chromium ignore ⌘A unless ⌘ itself goes down first), then the key down and up, then the
modifiers released in reverse order. A character key is looked up on the **current ASCII-capable keyboard
layout**, not by physical position (on AZERTY, `cmd+a` must press the key that types "a", not the one that
is "A" on QWERTY); Shift is added when the layout reaches the character with it (`+`). If the layout cannot
be read the ANSI position is used. This is one deliberate difference from the JXA script, which went by
the layout only for chords with a modifier and used physical positions for a bare character key. Named
keys always use their physical code.

**Raw steps** (`args.steps`, an array of objects, at most 20 000), the format of `MAC_INPUT_SCRIPT`:

| `t` | fields |
|---|---|
| `move`, `drag` | `x`, `y` (`drag` is a left-button drag event) |
| `down`, `up` | `b` (`left`/`right`/`middle`), `n` (click state) |
| `wheel` | `dx`, `dy` (wheel convention, lines) |
| `key` | `code`, `flags` (CGEventFlags raw), `down` |
| `keycode` | `code`: pressed and released |
| `text` | `s`: typed as Unicode (the JXA `text` went through System Events) |
| `sleep` | `ms` |

The `chord` step of the JXA script does not exist: send `{"kind": "key"}` instead.

### `foreground`

The application in front, as `MAC_FOREGROUND_SCRIPT`:

```
result: {"bundle": "com.apple.Safari", "name": "Safari", "exe": "Safari", "title": "…", "pid": 123}
```

`title` is the `AXTitle` of the application's focused window (empty without the Accessibility grant, or
when it has none). `no_foreground` when nothing is in front.

### `list_windows`

The open windows, front to back, normal layer only (layer 0), at most 60, as `MAC_LIST_SCRIPT`:

```
result: {"windows": [{"id": "123:4567", "title": "…", "app": "Safari", "bundle": "com.apple.Safari",
                      "focused": true, "bounds": {"x": 0, "y": 33, "width": 1200, "height": 800}, "pid": 123}]}
```

- `id` is `<unix pid>:<CGWindowID>`; the Node side validates it with `^[A-Za-z0-9:_.-]{1,64}$`.
- `title` is the window server's name: empty unless the helper holds Screen Recording.
- `app` is the owner name, `bundle` the bundle identifier (empty when unknown).
- `focused`: the first window of the front application in the list.
- `bounds` in points, or `null`.

### `window_at`

`args: {"x", "y"}` → `result: {"title": "…", "pid": 123}`, or `{"title": ""}` when no window is there.
The window a click at that point reaches: windows above the normal level (menu bar, Dock, Timon's
click-through ghost-pointer sheet) and fully transparent ones are skipped. The title is the window's
`AXTitle`, the window server's name otherwise.

### `focus_window`

`args: {"id": "<pid>:<CGWindowID>"}` → `result: {"state": "gone" | "activated" | "raised"}`.
`gone`: the process no longer exists (the caller treats it as a failure). `activated`: the application was
activated but no window could be raised (no Accessibility grant, or no usable window). `raised`: the
application is active and the window was raised (`AXRaise`). Floating windows of the application (layer
above 0) are never the one raised.

### `resolve_app`

`args: {"app": "<name | bundle id | path of an .app>"}` →
`result: {"name": "TextEdit", "bundleId": "com.apple.TextEdit", "exe": "TextEdit", "running": bool, "pid"?: 123}`.
Nothing is launched: the caller judges the application against the allowed list before `open_app`.

`app` is 1 to 1024 characters (`invalid_args` otherwise) and is read as:

- a **path** when it holds a slash or starts with `~`: it must be an existing `.app` bundle;
- a **bundle identifier** when it looks like one (`com.apple.TextEdit`) and an application has it
  (`NSWorkspace.urlForApplication(withBundleIdentifier:)`); otherwise it is read as a name;
- a **name**, with or without `.app`, case and accents ignored: a running regular application of that name
  first, then the folders `/Applications`, `/Applications/Utilities`, `/System/Applications`,
  `/System/Applications/Utilities`, `/System/Library/CoreServices/Applications`,
  `/System/Library/CoreServices` and `~/Applications`, by file name, then by localized name.

`name` is the localized display name (the Dock's), `exe` the `CFBundleExecutable`. `app_not_found` when
nothing matches.

### `open_app`

`args: {"app": …}` (as `resolve_app`) →
`result: {"name", "bundleId", "pid": 123, "launched": bool, "windowId"?: "123:4567"}`.

- A running application is only activated (`launched: false`); otherwise it is launched with
  `NSWorkspace.openApplication(at:configuration:)`, `activates = true`, and the launch is awaited for 10 s.
- The answer then waits up to 4 s for an on-screen normal window (layer 0) of the process; `windowId` is the
  first one, in the format of `list_windows`. Absent when none appeared in time (an application that opens
  no window, or one still starting).
- Errors: `app_not_found`, `invalid_args`, and `launch_failed` with `launchCode` (the `NSError` code, `-1`
  for a timeout or no process).
- Only the bundle id (or the name) is logged, never a path, which can carry the user's folders.
- `activate: false` (feature `virtual_input`): a running application is not activated, a launched one is launched
  with `activates = false`. The free-pointer mode opens an application this way.

### `wait_for`

Holds the request until a condition is met, then answers once: the replacement for the fixed pauses an agent
chains after an action. The helper polls inside (every `pollMs`, 50 to 500, default 80; an `element` read at
most every 250 ms). Reads only: nothing is typed or clicked.

`args: {"kind", "timeoutMs"?, "pollMs"?, …}` → `result: {"met": bool, "waitedMs": <ms>, …}`. `timeoutMs` is 0
to 15000 (default 15000) and is brought back, not refused; `0` is a single check. **A timeout is not an
error**: it answers `met: false`. The caller's socket timeout must exceed `timeoutMs`.

| `kind` | other args | met when | extra fields when met |
|---|---|---|---|
| `window` | `match` (at most 200 chars), `gone`? | a window whose title or application name contains `match` (case and accents ignored) is open, or, with `gone: true`, none is | `windowId` (not with `gone`) |
| `foreground` | `app` (name, executable or bundle id, case ignored, `.app` optional) | that application is in front | `app`, `bundle`, `pid` |
| `element` | `windowId`, `query` (1 to 200) | the window's tree holds an element whose name, value or role contains `query` (an ancestor kept only because of a match does not count) | `elementId`, the id of `a11y_action` |
| `stable` | `windowId`?, `quietMs`? (50 to 10000, default 300), `excludePids`?, `excludeWindows`? | the screen, or the window, has not changed for `quietMs` | `quietMs` |

- `stable` compares a coarse fingerprint: the capture drawn as 32 columns of gray levels. Two fingerprints are the
  same when their mean difference is at most 1 on a 0 to 255 scale, so a blinking caret does not count as a change
  but a menu opening does. The picture is never sent anywhere. With `windowOnly: true` and a `windowId`, the window
  alone is compared, as `screenshot` captures it. It needs Screen Recording (`screen_recording_denied`);
  `window_not_found` / `window_not_visible` as for `screenshot`.
- `element` needs Accessibility (`accessibility_denied`). A window that does not exist yet, or a tree too slow to
  read once, is retried until `timeoutMs`.
- `invalid_args`: unknown `kind`, a missing or too long `match`, `app`, `query`, a bad `windowId`.
- Only the kind and the numbers are logged, never a title, a query or an application name.

### `trust`

`result: {"trusted": bool}`: `AXIsProcessTrusted()`, the former `MAC_TRUST_SCRIPT`.

### `screenshot`

`args: {"maxWidth"?, "windowId"?, "windowOnly"?, "excludePids"?, "excludeWindows"?, "marks"?}` →
`result: {"mimeType": "image/jpeg", "data": "<base64>", "width", "height", "region"?, "window"?, "marksDrawn"?}`.
Needs Screen Recording (`screen_recording_denied`).

- `windowOnly: true` (with `windowId`, feature `virtual_input`): the window alone, whatever covers it
  (`SCContentFilter(desktopIndependentWindow:)`; `CGWindowListCreateImage` with `optionIncludingWindow` before
  macOS 14). The region and the size are those of the crop below, so a later click converts the same way; the
  person's windows in front of it never appear. `invalid_args` without a `windowId`.

- Without `windowId`: the main display. With `windowId` (an id of `list_windows`): the part of the main
  display that window covers. A window that is minimised, on another display, or less than 8 points wide
  or high once cut to the main display gives `window_not_visible`; an id nobody has, `window_not_found`.
  The picture is a crop of the screen, so windows in front of it appear.
- Geometry is that of `computer-use-geometry.ts`: `maxWidth` defaults to 1024 (1 to 16384), the width is
  `min(maxWidth, physical pixels of the area)`, never upscaled, the height keeps the ratio
  (`Math.round`), the window rectangle is cut to the display in whole points (`clipToDisplay`).
  `region` (points, relative to the display's top left) is present for a window capture and is what a later
  click is converted with; `window` is `{id, title, app}`.
- JPEG, quality 75, without the cursor. Taken with ScreenCaptureKit (`SCScreenshotManager`, macOS 14 and
  later) at the physical size of the area, then drawn once at the answered size with a high-quality filter.
  Before macOS 14, `CGWindowListCreateImageFromArray` (looked up at run time) is used instead.
- Left out of the picture: Timon's ghost-pointer sheet (a titleless window above the normal level, of the
  screen-saver level 1000, owned by `com.timon.desktop`), any titleless window above the normal level
  of a process in `excludePids`, and any window number in `excludeWindows`. The menu bar, the Dock and
  system dialogs stay. A development Electron has another bundle id: pass its pid in `excludePids`.
- `marks` (at most 200 `{"n", "x", "y", "w", "h"}`, `n` from 1 to 999, a non-empty rectangle in screen points of
  the global display space, as the tree's bounds) are drawn on the picture after it is resized: a thin frame
  (dark and 3 px wide, then yellow and 1.5 px wide) and the number in white on a dark tag at the frame's top-left
  corner, kept inside the picture, so both read on a light and a dark background. The answer then has
  `marksDrawn` (their count): a caller that gets no `marksDrawn` talks to an older helper and must not list
  numbers that are not on the picture. One bad mark refuses the whole request with `invalid_args`, before
  anything is captured. Which elements to number is the caller's choice (`computer-use-marks.ts`); the helper
  only draws rectangles and numbers, never a name. The log line gives the count and the drawing time
  (`marks=<n> drawMs=<ms>`).

### `a11y_tree`

`args: {"windowId", "maxDepth"?, "maxNodes"?, "query"?}` →
`result: {"windowId", "truncated": bool, "timedOut"?: true, "nodes": [...]}`. Needs Accessibility.
Same reading as `MAC_A11Y_SCRIPT` of `computer-use-a11y-darwin.ts`, through the AXUIElement API:

```
{"id": "123:4567#0.1.0", "path": "0.1.0", "role": "AXButton", "sub": "AXCloseButton", "name": "…", "value": "…",
 "enabled": true, "focused": true?, "bounds": {"x", "y", "width", "height"}?, "actions": ["press", …]}
```

- `path` is the dot-joined index path from the window element (`0`, `0.1`, `0.1.0`), nodes come parents first;
  `id` is the window id, `#`, the path: the element id of `a11y_action`. `role` and `sub` are the raw AX
  role and subrole; the contract's roles are mapped on the Node side (`macRole`). `bounds` are screen
  points. `name` is the first of `AXTitle`, `AXDescription`, `AXPlaceholderValue`, `AXLabel`; `value` is
  read for text-like roles only (empty otherwise), and never for a password field (subrole `AXSecureTextField`):
  it is named, its value stays empty.
- **Kept reading** (`TreeCache.swift`): a complete reading (depth 15, up to 1500 nodes, not cut by the deadline:
  the reading of a request with `maxNodes: 1500` and no tighter `maxDepth`, or of a `query`) is kept for one
  window. A later `a11y_tree` of that window is answered from it, cut to its own `maxDepth`, `query` and
  `maxNodes`, as long as it is at most 5 s old. It is dropped by every `input`, `a11y_action`, `focus_window` and
  `open_app` (even a failed one), and by any accessibility notification of its application (an element created,
  destroyed, moved, resized, its value, title, focus, selection or rows changed, a menu opened or closed), which
  an `AXObserver` on the main run loop delivers. 250 ms after such an action the window then in front is read
  again on a background queue, unless the screen cannot be used, so the next request finds it ready. A reading
  that started before a drop is not kept. The log line says `source=cache` or `source=read` and how long it
  took; the prefetch logs `tree prefetch nodes=<n> ms=<ms>`.
- `maxDepth` defaults to and is capped at 15, `maxNodes` defaults to 400 and is capped at 1500; values
  beyond are brought back, not refused. `query` (at most 200 characters, case-insensitive) keeps the nodes
  whose name, value or role contains it, and their ancestors; `maxNodes` then counts the nodes kept (the
  reading itself goes up to 1500).
- `truncated`: depth, node limit or deadline reached. The reading stops after 6 s: the nodes read so far
  are answered with `timedOut: true`; if only the root was read, the error is `a11y_tree_too_large`.
  `a11y_element_stale`: the window is gone.
- Electron and Chromium build their tree only when asked: `AXManualAccessibility` is set on the application
  element before every read, and `AXEnhancedUserInterface` as well for applications whose bundle holds the
  Electron or Chromium framework. The first read of an application waits 300 ms for its tree to appear.

### `a11y_action`

`args: {"id": "<window id>#<path>", "action", "value"?}` → `result: {}`. Needs Accessibility.
`action` is one of `press`, `focus`, `set_value` (needs `value`, at most 2000 UTF-16 units), `select`,
`expand`, `collapse`, `show_menu`, `scroll_into_view`: the actions the node listed in `actions`.

- `a11y_element_stale`: the window or the element at that path is gone.
- `a11y_action_unsupported`: the element does not accept it; `error.actions` lists what it does.
- `a11y_failed`: the system refused; `error.axCode` is the `AXError`.
- The written value is never logged, only its length.

### `a11y_probe`

`result: {"check": "ok" | "missing"}`: `probe()` of the darwin backend (the Accessibility grant).

### `quit`

Answers `{"quitting": true}`, then exits and removes the socket.

## Free pointer

The "Foreground, free pointer" mode of an application (`virtual` in the agent's list) lets the person keep their
mouse and keyboard while an agent works in that application: the service sends its clicks, keys and scrolls with
`input.target`, captures the window alone (`screenshot.windowOnly`), never activates it (`open_app.activate:
false`, `focus_window` only remembers the window) and draws the agent's pointer where it acts, without gliding the
real one. Whether an application acts on events posted to its process is its own choice: the service never falls
back to the real pointer. It refuses with `computer_virtual_input_unsupported` (which proposes the Foreground mode)
when the application is known to ignore them, when a typed text left the window and its focused value unchanged
(`verify`, `effect: "unchanged"`; the application is then refused for the rest of the session), on a helper
without `virtual_input`, and on Windows and Linux.

### The study (step 1)

`probe/virtual-input-probe.swift` is a hand-run tool, out of the automated tests and of the bundle: it types
"timonprobe" into the focused field of an application, erases it with Backspace, clicks the window's centre and
scrolls, with the application in front and then behind Finder, all with `CGEventPostToPid` and the window fields
above, and says for each whether the application took it, whether the real pointer moved and whether the
application in front changed. Build and run it from a terminal that holds the Accessibility grant (instructions at
the top of the file).

**Not measured yet.** It could not run where this mode was written: a Timon mission holds neither the Accessibility
grant (`AXIsProcessTrusted() == false`) nor the right to post events (`CGPreflightPostEventAccess() == false`), and
the system drops such events without a word (10/12/2026). The table below is what each toolkit is expected to do,
from how it reads its events; every cell stays a hypothesis until the probe has filled the "measured" column on a
real session.

| Application (toolkit) | Unicode text, keys | Click (fields 91/92) | Scroll | Expected | Measured |
|---|---|---|---|---|---|
| TextEdit, Notes (Cocoa) | the key window's first responder takes them, in front or behind | delivered to the window; an inactive window may take the first click as "activate" only | delivered | works | — |
| Safari (Cocoa + WebKit) | taken by the focused web view | as Cocoa; web content may ignore a click to an inactive window | delivered | partly | — |
| Chrome (Chromium) | taken when the page has focus | Chromium checks the window's key state: clicks behind are often dropped | usually taken | partly | — |
| Discord, VS Code (Electron) | as Chromium | as Chromium | as Chromium | partly | — |

What is known to fail, by design of the mode: an application in front of nothing (a menu bar extra, a full-screen
space on another display), secure input fields (macOS blocks synthetic keys into a password field while secure
event input is on), and any application whose window is minimised (`window_not_visible`). The lists of the service
(`desktop/src/computer-use-virtual.ts`: the applications offered in this mode when added from the open windows, and
those refused up front) follow this table and are to be corrected from the measured column.

## Privacy

Typed text, key combinations and window titles are never logged: the helper writes to stderr only command
names, kinds, counts and lengths.
