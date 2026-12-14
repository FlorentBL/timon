# Why the extension asks for each permission

Every entry of `permissions` in `manifest.json` is listed here once, with what each feature does with it and what
breaks without it. A test (`test/manifest.test.mjs`) fails if one is added without a section.

The extension holds no standing access to websites:

- `host_permissions` is the loopback daemon only;
- `optional_host_permissions` (`http://*/*`, `https://*/*`) is never granted at install: Chrome asks for **one origin**
  at a time, on a click (a page the panel cannot reach, the selection bubble, a page watch read by your own Chrome, a
  journey being shown), and the person can refuse or take it back;
- the same optional entry also backs **Allow on all sites**, a switch in the panel's Settings (off by default, never
  asked at install). Why broad origins are declared at all: Chrome only lets an extension request an origin it lists in
  `optional_host_permissions`, and "every site" is the one choice that ends the per-site question for a person who
  attaches, compares, annotates, fills, keeps and watches pages all day. It is requested on the person's click
  (`chrome.permissions.request`), shown from Chrome's own state (`permissions.contains`, kept current by `onAdded` /
  `onRemoved`) and given back with `permissions.remove` when it is switched off. It never sits in `host_permissions`.
  It changes **when Chrome asks**, not **when a page is read**: pages are still read only on a click, autonomous agents
  keep their own safeguards (blocked sites, approvals, pause), and blocked sites stay blocked. `test/manifest.test.mjs`
  guards that the broad origins are optional only;
- the one address of a **Timon on another computer** is such an optional host permission too: when the person connects to a
  Timon on a server (the welcome screen's "Timon on another computer"), Chrome asks for that HTTPS origin only, on the
  click that connects, and the extension gives it back when the person signs out or the pairing fails. Nothing else
  changes: it is the same `optional_host_permissions` entry, never granted at install, and it only lets the extension
  talk to the Timon the person typed (see "Timon on a server" in the user documentation);
- it declares **no content script**: the selection bubble is registered afterwards, for one site at a time (see
  `scripting`);
- `externally_connectable` is the loopback origins, so the Timon web app can hand over the pairing token and the pairing page the daemon opens in a profile can hand over a one-time code. The extension takes the code only while it is not paired, and redeems it at the origin that served the page; a page can never repoint an existing pairing.

## Microphone (no manifest permission)
Dictation uses the browser's speech recognition, which asks Chrome for the microphone through its normal prompt. The
prompt may not appear inside the side panel, so on a refusal the panel opens `src/mic.html`, a page whose only job is
to show it (the stream is opened and closed at once, nothing is recorded). Chrome may send the audio to its own speech
service; that is why dictation asks the person first and has an off switch. Reading aloud needs no permission: it
plays audio the local daemon returns.

## `sidePanel`
Shows the conversation beside the page. Without it there is no interface.

## `storage`
- `local`: the pairing token, the site decisions ("always" / "refuse" per origin), the voice choices, the last view of
  the Timon tab and the bubble's settings. Nothing leaves the machine.
- `session`: what the panel hands over between its parts (a question from the context menu, a card count, the open
  conversation, the annotation in progress).
- `sync`: only the suggested-action rules you write yourself, so Chrome carries them to your other signed-in browsers.

## `activeTab`
Reads the page the person is on when they click "Attach this page" or the toolbar icon, and only then. A click on a
context-menu item grants it for that page too, which is what the capture of a zone, the task form's picture and the
annotated picture use (`tabs.captureVisibleTab`, once, when the person sends). Without it the points of an annotation
are sent with no picture.

## `scripting`
Runs one function at a time, in the tab, on the person's click (never in the background, except where said). Autonomous agents
do **not** use it: they read pages through `debugger`, which needs no host permission (see below).

| Function | When | What it does |
|---|---|---|
| `src/page.js` | "Attach this page", "Compare" (for each ticked tab), the task form | Reads the visible text or the selection. Never a password, payment or form value. |
| `src/formfill/tool.js` | "Fill with Timon" | Reads, fills and restores the form. Never submits; never reads or fills password, payment, one-time-code or identity fields. A light check while the panel is open only counts forms, on a tab the extension can already reach. |
| `src/watch/page-script.js` | Creating a page watch, and each check of a watch only this Chrome can read | Detects prices, lets the person point at an element, reads the watched text. |
| `src/teach/page-script.js` | "Show Timon once", after **Start showing** and the site's approval | Listens to clicks, typing (never a password, payment or one-time-code value), keys and scrolling; removed when the person stops, leaves the view or closes the tab. Reports only to the panel. |
| `src/annotate/page-tool.js` | "Annotate this page" | A canvas in a closed shadow root where the person pins comments and draws. Records each mark's selector, tag, visible text (never a field's value) and box. Removed when the person leaves, sends, or closes the panel (the service worker removes it too). |
| `src/ask/lasso.js` | "Capture an area" in the context menu | The overlay on which the person draws the zone. |
| `src/lend/page-scripts.js` | A lent tab | The halo and the helpers the agent's commands run through, in an isolated world. |

It also registers the selection bubble (`src/selection/`, `chrome.scripting.registerContentScripts`). That is a content
script, but not a declared one: a declared script would run on every page from the first install. The person turns the
bubble on for a site in Settings, Chrome asks them for that one site, and only then is the script registered for that
origin. Turning it off unregisters it and gives the permission back. It reads what the person selects, never a password
or payment field (it checks the field before it reads anything, and refuses a selection that sweeps over one), and by
default no text field at all. It holds no token: it asks the background script, which refuses any sender that is not a
site the bubble is on for. To wear the Timon look it loads the mascot drawing code and the Inter font of the extension
(`web_accessible_resources`, for web pages only: those two paths, nothing else). The card lives in a closed shadow
root; the font is registered under a name only the card uses. A page can learn that the extension is installed by
asking for those files; it learns nothing else.

## `offscreen`
Keeps the link to the local daemon alive while the panel is closed: it holds the control stream that tells the
extension a question or an authorization is waiting (badge and notification), the tick of the page watches, and the
stream of commands for the autonomous agents (Settings, on by default, switchable off).

## `debugger`
Drives a tab the person lent to an agent (Chrome DevTools Protocol 1.3): reads it, clicks, types, takes a screenshot,
takes the small capture of each step of the history, and the few pictures per second of the live view of a tab lent in
the background (only while the panel looks at them). Attached when a command arrives for a lent tab, detached after 30 s
without one (or without a live view); Chrome shows its own "started debugging this browser" bar meanwhile. Scripts run
in an isolated world. Without it a tab cannot be lent; the rest of the extension still works.

Also drives the tabs of an **autonomous agent** (Settings, on by default, switchable off): real mouse and keyboard events, screenshots and
`javascript_exec`. This is the most sensitive use of the permission, so it is limited: only the tabs the agent itself opened,
never the person's others; never typing in a password field; blocked sites and the optional per-site approval apply first;
`javascript_exec` has its own switch, off by default, and runs in an isolated world (it sees the page's DOM, not its scripts,
and the page cannot see it). It is NOT stopped at password fields, which is why it is off by default. Attached on demand,
detached after 30 s without a command.

It is also how an autonomous agent **reads** a page (`get_page_text`, `read_page`, `find`, `form_input`, `upload_file`, `handle_dialog`, `wait_for`, `downloads`, the position of an element
for a click): the extension's own page functions (`src/agents/page-scripts.js`) run in the same isolated world, through
`Runtime.evaluate`. That is deliberate. `chrome.scripting` would need a host permission for each site, and the extension holds
none beyond the loopback daemon and never asks for `<all_urls>`; the debugger needs none, and is limited by the same rules (the
agent's own tabs, blocked sites, per-site approval, pause, no password field).
The same goes for the iframes of those tabs, including the ones of another site, which live in another process: the extension
attaches to them through the debugger session of the tab (`Target.setAutoAttach`, iframes only) and reads each one only if its
origin passes the same site rules as a page. Chrome's own isolation between sites is not bypassed: each frame is read by a page
function running in an isolated world of that frame, never across frames.

## `background`
Keeps Chrome running in the background (and with it this extension) after its last window is closed. Without it, on macOS
and Windows, Chrome unloads the profile when the person closes its last window: the extension stops, and an autonomous agent
(Settings, on by default) could no longer reach this Chrome. It shows no warning at install and gives the extension no access
to anything: it only keeps the process alive. A person who does not want Chrome to stay in the background turns it off in
Chrome's own setting ("Continue running background apps when Google Chrome is closed").

## `tabs`
- Autonomous agent: reads the address and title of the tabs it opened itself (never the person's others), to keep them apart per
  agent, apply the blocked-site rules (also after a redirect) and tell the person which site each agent is on.
- Lent tab: reads its address and title, reports when it closes or navigates (the lend ends at once), closes it when
  the agent asks and the person allowed it. Only tabs the person lent are read this way.
- "Compare tabs": lists the address and title of the tabs of the person's window in the picker; the text of a tab is read
  only for those they ticked, on the click on "Compare".
- "Show Timon once": reports the recorded tab's address changes (they become steps) and the end of the recording if the
  tab closes.
- Page watch read by your own Chrome: opens, reads and closes a background tab, only on a site the person allowed when
  creating the watch, only while Chrome is open. A taught routine opens its first page the same way, on a click.
- Timon tab (optional, off by default): when switched on, a tab Chrome just opened on its own new tab page is sent to the
  extension's page (`src/newtab/takeover.js`). Only the address of a newly created tab is read, in a normal window;
  private windows are skipped. The manifest declares no `chrome_url_overrides`, which could not be switched off.

## `tabGroups`
Puts a lent tab, and every tab of an autonomous agent's window, in a group named "Timon · <agent>", so the person sees at a
glance which tabs an agent can reach. Without it the lend still works, without the group.

## `notifications`
Brings the person back while the panel is hidden: an agent needs an answer (approval card, question, permission; a click
opens the control room), a page watch fired, or a taught routine is due (a click opens the journey's first page and asks
to lend it). Without it the card waits in the panel and the badge (silence is a refusal after 100 s on a lent-tab
approval), and the alerts still reach Timon's notification centre.

## `downloads`
Three uses, all on the person's own computer:
- **Lent tabs.** A download started right after an agent's action on a tab the person lent is paused and always asked about;
  it is resumed or cancelled by the person's answer. Without it a lent tab could start a download unnoticed. The history's report
  is saved through a `blob:` download of the extension itself, which the guard does not mistake for an agent's.
- **`downloads` without a `url` or `ref`** (autonomous agents). The extension listens to `onCreated` and `onChanged` and keeps, in `chrome.storage.session` (gone with the
  browser, and with the agent's session), only the downloads that belong to an agent: the ones it asked for, and the ones a page of its own started within 30 s
  of its action, judged by the page's address and the download's referrer. The agent reads their name, state, size and final path (the location on the person's disk
  is therefore told to the agent that fetched the file, and to no other); the person's own downloads and other agents' are never kept or shown. Chrome gives no tab for
  a download: the method is a best match, and its limits (a download the person starts on the same site in those seconds, a slow export that starts later) are in `API.md`.
  The agent cannot open, move, delete or read the file through the extension.
- **`downloads` with a `url` or `ref`.** Starts a download with `saveAs: false`, in the person's browser (its cookies, so a file behind a login comes). Only http(s) addresses,
  never `blob:`, `data:`, `file:`; the address, and any redirect it follows, must pass the person's site rules (a blocked site, or one refused when asked, is
  cancelled and its file removed). The file lands in the folder Chrome is set to download to, with a name that never overwrites another.

### The debugger and the page's console and requests (autonomous agents)
The debugging interface also feeds `console_messages` and `network_requests`, so that an agent can debug a site. Two domains are switched on: `Runtime` and `Log`
when an agent's tab is attached (what the page logged, its uncaught errors, what the browser reports about CSP, CORS and failed loads), and `Network` only at the first time an agent asks for the
requests of that tab (it makes Chrome report every request, so it is not on for nothing). What is kept: the last 300 console entries and 500 requests of each of the agent's own tabs, in memory
(never written), emptied with the tab, on **Stop** and **Stop all**. What the agent reads has its credentials replaced by `[hidden]` before they are stored: `Cookie`, `Set-Cookie`, `Authorization`,
anything named like a token, key, secret, signature, password, code or session in a header, an address or a form; the cookie values Chrome reports separately are never read. What a page sent in a
request body is not shown when the page has a password field or the address is a sign-in. The body of an answer is only given when the **JavaScript** switch (off by default) is on, as text,
at most 20 000 characters, with the same hiding. It is inspection of a page the agent may already read; it adds no site access.

## `contextMenus`
Adds the items of the right-click menu, all created together in `src/ask/menu.js`:
- "Ask Timon" (on a selection, a link or an image) and "Capture an area for Timon";
- "Create a Timon task from this page" (page, selection): reads the page's address, title and selection and opens the
  task form; nothing is sent until the person presses the button there;
- "Keep this in Timon" (page, selection): opens the form that keeps the page; nothing is read or sent until the person
  presses "Keep".

A click is the person's action: it lets the panel open and grants `activeTab` for that page. Without the permission
there is no context menu; the panel (its views and buttons) and the bubble still work.
