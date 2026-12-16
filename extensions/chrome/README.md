# Timon for Chrome (side panel)

Manifest V3 extension for Chromium browsers (Chrome 116+). It is a client of the
daemon's `/api/chrome-extension/*` routes on loopback. No build step, no npm
dependency: load this folder with "Load unpacked" in `chrome://extensions`.

Location is provisional, pending the maintainers' answer on issue #202.

- `src/api.js`: the only module that calls the daemon.
- `src/background.js`: opens the panel on icon click, receives the pairing token
  from the Timon web app (`onMessageExternal`, loopback origins only).
- `src/offscreen.*`: keeps a link to the daemon while the panel is closed.
- `src/theme.css`: the Timon theme tokens (a copy of `plugins/theme-timon`, dark first, light under `prefers-color-scheme`); `fonts/`: Inter, with its licence. `src/markdown.js`: a safe Markdown subset parsed to data and drawn as DOM nodes; `src/icons.js`: SVG icons built as nodes. Nothing in the panel writes markup (no `innerHTML`).
- `src/mascot/`: the agents' mascots, drawn as SVG nodes without React or a dependency, from the same data as the app (`skulls.js` and `accessories.js` are copies to refresh when the app's `mascot-2d-data.ts` / `mascot-accessories.tsx` change; `geometry.js`, `states.js`, `look.js` and `motion.js` are small ports). `draw.js` builds a mascot (`createMascot`), `motion.js` gives it its life (expression changes, blinks, gaze, hops with Web Animations and timers, never started under `prefers-reduced-motion`), `look.js` checks the daemon's `look` field by field and picks which head an agent shows (its pick, else picture, mascot, emoji, initial: the app's order).
- `src/suggest-rules.js` (pure: URL globs, default rules, agent choice by name, role and project, import/export), `src/suggest-store.js` (the person's rules in `chrome.storage.sync`, one item per rule), `views/suggest.js` (the suggested actions of the home and the composer) and `views/settings.js` (the rules screen). `e2e/capture-suggest.mjs` checks them in a real browser.
- `e2e/capture-views.mjs`: screenshots of every view, light and dark, from a fixture (no daemon), at a given panel width.
- `src/ask/`: asking without opening the panel. `core.js` (pure: quick instructions, what a menu click names, the agents to offer, the lasso's crop), `store.js` (the request waiting for the panel, recent agents, the bubble's settings and sites), `menu.js` (the two context-menu items and the lasso flow), `lasso.js` (the overlay injected on a click), `sites.js` (the bubble is registered per site, after Chrome's prompt, never declared), `bridge.js` (the background half of the bubble: the page-side script never holds the token, and only a site the bubble is on for is answered).
- `src/selection/`: the bubble, as a classic content script (`logic.js` holds the rules, apart from the DOM so a test loads it as it is: what is never read, text length, placement; `content.js` draws it in a closed shadow root from nodes and text).
- `src/views/ask.js`: the ask view (agent, quick instruction, the quoted text or the captured zone).
- `e2e/ask.mjs`: the bubble on a real page, the lasso and the ask view, in Chrome for Testing against a fake daemon. `e2e/capture-views.mjs`: screenshots of every view, light and dark, from a fixture (no daemon), at a given panel width.
- `src/agents/`: the autonomous agents (absorbed from the separate "Timon in Chrome" extension, MIT, same author). `settings.js` (what the person decided; autonomous agents on by default, the rest off), `access.js` (pure: blocked sites with subdomains, ask before each new site, "only this time"), `sessions.js` (one window and one tab group per agent, only its own tabs; a request typed in the side panel is answered in the panel's window instead, the panel sends its `window_id` with the message and the daemon passes it back as `panel_window_id` on that mission's commands; stopping then closes the agent's tabs, never the person's window), `cdp.js` (the only `chrome.debugger` user of this part; `javascript_exec` runs in an isolated world), `debug.js` (the console and request buffers of the agents' tabs, in memory, and the hiding of credentials), `tools.js` (the tools), `halo.js` (the lent tab's halo and mascot drawn on the page the agent acts in, off after 20 s idle, hidden for its screenshots; the offscreen document draws the mascot), `index.js` (runs a command, presence, stop), `approve.*` (the approval window); `views/agents-settings.js` is the Settings section and the control room lists the running agents. Tests: `test/agents-*.test.mjs`; `e2e/agents.mjs` runs it all in Chrome for Testing against a fake daemon; `e2e/mcp-agents.mjs` goes through the real chain (the `chrome` MCP server, a witness daemon, the extension) and includes opening a closed profile (`profile_key` in presence, `orchestrator/src/host/chrome-profiles.ts`). Lending a tab (`src/lend/`) is separate and unchanged.
- `src/sidepanel.*`: the entry point only; it registers the views and opens the right one. Home content: `home.js` holds the pure helpers (grouping, search, dates).

## Pairing by code on Brave

Symptom reported on Brave: a code generated in Timon › Settings › Chrome extension, typed in the extension with the address Timon shows, ends on "Pairing failed" and no extension appears as paired.

What was checked (daemon side, `routes.test.ts`): the route answers a wrong, used or expired code with 401 `invalid_code` and the CORS header for the extension's origin, refuses a caller that is not an extension with 403 `extension_origin_required`, and answers the preflight of an extension that is not yet paired. The code is normalised by the daemon (case, dashes, look-alike characters). So a refused code reaches the extension as a readable refusal.

What was NOT reproduced: Brave 156 ignores `--load-extension` (like branded Chrome 137+), so the extension could not be loaded in an isolated Brave profile and the failure was not observed there. The cause on the reporter's machine is therefore an unconfirmed hypothesis. The most likely one: Brave (or its Shields / local-network permission) blocks the extension's request to `127.0.0.1`, which the extension sees only as a network error, the same as a stopped daemon. Until the extension reported every failure as "Pairing failed", the two could not be told apart.

What the extension now says instead:

- nothing answers at the address: how to check Timon, and, for a browser that blocks local access, the Brave steps (Shields of a Timon tab, `brave://settings/content`, local network access); if Timon runs on another port of this computer, that address is offered;
- the code is wrong, used or older than five minutes: generate a new one;
- too many attempts (429): wait a minute;
- the daemon answered but refused the caller (403 / 421): check the address;
- empty address, address that is not `http://127.0.0.1:<port>` or `localhost`, empty code: each is named.

If a Brave user still reports "nothing answers" while Timon is running, ask them to open `<address>/api/chrome-extension/hello` in a Brave tab (it must show `{"product":"timon",…}`), then to try the same from the extension with Shields down.

## What the mascot shows

The thread header carries the agent's mascot and a status line. The phase comes from the conversation stream (`sse.js: phaseOfFrame`, plus the lend commands, which mean "acting in the tab"): thinking, writing, working (a tool runs), acting, waiting (a question tool, or an approval card open), done and error, which settle back to rest after 2.6 s. `states.js` maps each phase to a mascot state. On the lent tab, the halo draws the agent's small mascot (`lend/page-scripts.js: haloFn`, rebuilt node by node from data through a tag allowlist) and moves it next to the element the agent clicks or types in.

## Architecture of the panel

The panel is one module per view under `src/views/`, so several features can add a view without touching the same file.

- `views/router.js`: `register(name, render)` and `go(name, ...args)`. Views open each other through `go`, never by importing one another. `sidepanel.js` holds the only `register` lines.
- `views/state.js`: what views share (`state.conn`, the running stream `state.abort`, the lend controller) and the "last conversation" memory.
- `views/dom.js`: `el` and `show` (nodes and text only, never markup). `views/frame.js`: header, island, notice, agent avatar, failures and sign-out.
- `views/pairing.js`, `views/home.js`, `views/thread.js`, `views/lend.js` (the lend chips, button and approval cards of a thread), `views/compare.js` (the tab picker and the table exports; the reading and export logic is in `src/compare.js`).
- Other views, each with its pure logic apart: `control.js` (the control room), `task.js` (a task from the page), `memory.js` (kept pages), `annotate.js`, `fill.js`, `history.js` and `live.js` (the lent tab's journal and live view), `watch.js`, `teach.js`, `group.js` (several agents in lanes), `voice.js`, `newtab.js`, `suggest.js`.
- **Settings** is one screen (`views/settings.js`), by section: the selection bubble and its sites and the Timon tab (`views/ask-settings.js` builds those two), the voice switches (`voice.js: voiceSettings`) and the suggested-action rules. The header gear and the suggestions' sliders button both open it. A setting added by a feature goes in a section there, not in a screen of its own.
- **Composer**: the page attachment and the microphone sit in the row; the other tools (compare, lend, background lend, history, form fill) are the buttons of the "More" menu (`thread.js`), so a new tool is one more button in that menu.
- **Home**: search and the round "+" (`views/page-actions.js`: one list of the actions on the page, the same ones as the right-click menu), one compact suggestion line (never on Timon's own origin, `chrome://` or a blank tab: `suggest-rules.js: suggestible`), the greeting (the latest agent's mascot salutes once per panel opening), the recent conversations with live heads, the projects, and a folded Library (kept pages, watches).
- **Look**: `appearance.js` resolves the scheme ("Like Timon" reads `GET /me` → `appearance.scheme`, or Light / Dark / System, stored in `chrome.storage.local`) and sets `data-theme` on the root of the panel and of the Timon tab; `theme.css` has the light tokens under `data-theme='light'` and, with no choice made yet, under `prefers-color-scheme`. Views ease in with Web Animations (`views/dom.js: settle`, nothing under `prefers-reduced-motion`); empty states carry Timon's mascot (`views/frame.js: mascotEmpty`).
- **Context menus** are all created in `ask/menu.js: createMenus` (one `removeAll`, then every item); the click handlers live next to the feature (`ask/menu.js`, and `background.js` for the task and keep items).

- The Timon tab is a page of its own (`newtab.html`, `newtab.js`, `newtab.css`) with `views/newtab.js` for the rendering (it takes its browser and daemon actions in a `ctx`, so tests use fakes) and `newtab/model.js` (pure: the model, the cache, the greeting) and `newtab/takeover.js` (the opt-in redirect of Chrome's new tab page, registered in `background.js`). `e2e/newtab.mjs` checks it in a real Chrome.

To add a view: create `views/<name>.js` exporting a `render…` function, register it in `sidepanel.js`, open it with `go('<name>', …)`, add its `t()` messages to both locales, and its test under `test/`. Keep shared files (`sidepanel.js`, `background.js`, the manifest, the locales) to minimal additions.

Connecting (the journey): Timon's own app lists every browser profile with its state, one main button "Add to all my profiles" (greyed out until the store id is set) that drops the browsers' own external-extension entry (`orchestrator/src/host/chrome-external-extensions.ts`, `chrome-extension/everywhere.ts`) so each Chrome-family profile offers the extension and pairs once enabled, and one button per profile (`Settings › Chrome extension`, and a home card while nothing is connected). "Add to this profile" makes the daemon open that profile on the install page (the Web Store once `WEB_STORE_EXTENSION_ID` is set, else a provisional page for contributors), wait for the extension to appear in the profile's folder, then pair it through the one-time code with no click (`orchestrator/src/chrome-extension/autonomous.ts: addExtensionToProfile`). One switch there turns autonomous agents on for every connected profile, after an explicit consent recorded once (`shared-settings.ts: setAutonomyByPerson`; only a signed-in person reaches it). An extension installed on its own opens a welcome screen (`views/pairing.js`, `discovery.js`): it looks for Timon on the usual local ports through the public `GET /api/chrome-extension/hello` and pairs with one click that a person approves in Timon. `e2e/onboarding.mjs` runs the whole journey with two throwaway profiles. Publishing: `store/` (listing, permission justifications, privacy text, `PUBLISHING.md`) and `node extensions/chrome/store/package.mjs`.

Pairing: the web app sends `{ type: "timon-pair", token, base_url }`; fallback is the daemon
address plus a one-time code typed in the panel. The token lives in
`chrome.storage.local`; "Sign out" removes it.

Security: any page on a loopback origin can reach `onMessageExternal`. A page may
only pair when no connection exists, or refresh the token of the daemon origin
already paired; it can never repoint an existing pairing elsewhere (disconnect
first). The offscreen document has no `chrome.storage`: it asks the service
worker for the connection (`get-connection`).

Attaching the page: the "Attach this page" button reads the active tab on that
click only (never in the background, no content script, no standing access to
websites). It uses `chrome.scripting` to run one function in the tab
(`src/page.js: readPage`) and `activeTab` for the tab Timon was opened on. Chrome
does not grant `activeTab` on a click inside the side panel, so for a tab it
cannot see the panel asks to click the toolbar icon on that page; when the tab is
visible but injection is refused, it asks for that ONE origin through
`optional_host_permissions` (a prompt the person can refuse).
What is sent: URL (no credentials, no fragment), title, and the selection if there
is one, else the visible text, cut at 50 KB (the daemon's own cap) with the cut
reported. Never read: password and payment fields, any form value (inputs,
textareas, selects, editable regions, and a selection made inside one), hidden
content, scripts, other frames. A chip (title + domain) previews it and can be
removed before sending. `chrome://` pages and the Web Store are refused with a
message. The daemon frames the page as untrusted data (`page-context.ts`).

Lending a tab (`src/lend/`, daemon contract in `API.md`): the person lends the active tab to the agent of the open
conversation ("Lend this tab"), revocable. `presence.js` announces it (5 s / 30 s), `executor.js` runs each
command behind its guards (deadline, vocabulary, lent tab, web page, site approval, sensitive field),
`cdp.js` drives the tab with `chrome.debugger` (attached on demand, detached after 30 s, isolated world),
`policy.js` holds the approvals (once / always / deny, 100 s then refusal; password, card, frame, OAuth and
download are asked every time), `controller.js` wires the tab group, the halo, the downloads guard and the
notification. Commands arrive on the conversation's stream during a turn typed in the panel, so the lend works
while the panel is open. Permissions are justified in `PERMISSIONS.md`. Not verified against a real Chrome in
this change: the DOM-side scripts (`page-scripts.js`) and the debugger calls are covered by fakes only.

Privacy: see `PRIVACY.md` (nothing leaves the machine). Permissions: `PERMISSIONS.md`. Daemon contract: `API.md`.

Tests: `node --test extensions/chrome/test/*.test.mjs` (plain Node: the daemon's tsx loader reads these `.js` files as CommonJS). They also run in the daemon suite, through `orchestrator/tests/chrome-extension-suite.test.ts` (so `npm test` in `orchestrator/` and CI cover them). Smoke check in a throwaway Chromium profile
(no dependency; skipped without `CHROMIUM_BIN`): `CHROMIUM_BIN=... node extensions/chrome/e2e/load-extension.mjs`.

Real run (optional, for trials before a pull request): `e2e/real-run.mjs` drives the real panel (`sidepanel.html` in a tab of a throwaway Chrome for Testing, through DevTools) against a REAL daemon and a REAL agent, on local test pages it serves itself. It signs in as the person, authorises the extension through the API, then runs the scenarios below, each checked on what is observable (the panel, the page, and what the daemon recorded):

- `attach` (join the page, `page_attached` in the history, the answer names the page), `lend` (approval, halo, the agent clicks in the lent tab, journal), `live` (background copy and its live picture), `fill` (form proposed and read back, never submitted), `public` (https://example.com, only with `TIMON_E2E_PUBLIC=1`);
- `annotate` (two pins with comments and a frame drawn on the page, sent to the project's coder: the daemon records the message with the annotations attached, the answer quotes a comment, the layer leaves no trace), `ask` (the selection bubble turned on for the site and its quick instruction answered; the "Ask Timon" menu quoting the selection; the lasso zone sent as a picture and answered; the menu and lasso code is the extension's own, fired as the menu click would, since a native menu cannot be driven), `compare` (three tabs ticked, one table in the thread, CSV export read back), `keep` (keep the page, find it by a search, ask the agent about it, delete it), `task` (a task made from the page in the test project, found on the daemon, deleted at once), `watch` (a watch on a local page, the page changes, the extension reads it and the daemon raises the alert that the extension's tick acknowledges, then the watch is deleted), `group` (one message to two agents, two lanes with their answers; a second test agent is made and deleted), `teach` (record a short journey, review it, save it as a skill, read it back on the daemon, delete it), `control` (the agent is told to use its question tool: the card shows in the control room, is answered from the panel, and the agent's reply quotes the answer);
- `remote` ("Timon on another computer", D2/H2): a small HTTPS relay (the app's real relay, `e2e/remote-relay.mjs`) with a throwaway self-signed certificate on `timon-remote.test`, which only the throwaway browser resolves (`--host-resolver-rules`) and trusts (`--ignore-certificate-errors`); anonymous and cookie requests refused, plain http refused before any permission, pairing with a one-time code, a message through the relay, and a relayed pairing that does not name its address refused (`remote_origin_required`). It needs `openssl` and the orchestrator's `node_modules`.

Settings: `TIMON_E2E_BASE` (e.g. `http://127.0.0.1:3200`, a throwaway daemon), `TIMON_E2E_EMAIL`, `TIMON_E2E_PASSWORD_FILE`, `TIMON_E2E_AGENT` (default `testeur`), `TIMON_E2E_PROJECT` (the test project: where `annotate` finds a coder and `task` creates its task), `TIMON_E2E_REPLY_MS` (wait per answer, default 180000), `TIMON_E2E_ONLY=attach,lend` (a comma list of the names above), `TIMON_E2E_HEADFUL=1`, plus `CHROMIUM_BIN` and `CHROMIUM_NO_SANDBOX=1` as above (some Chromium builds crash the extension page without it). The browser loads a COPY of the extension that also holds `<all_urls>` (a tab opened over the debugging port has no activeTab and no prompt to click, so a host permission cannot be granted otherwise); the copy lives in the throwaway profile, the extension in the repository is unchanged. It writes `/tmp/timon-captures/real-*.png` and `real-report.md` (scenario, OK / KO / SKIP, an extract of the agent's answer), deletes what the scenarios made (task, watch, kept page, skill, second agent, pairing token), removes the browser, the profile and the token (and closes the session) even after a failure, and exits 0 only when no scenario failed. A scenario that cannot run here is SKIP with its reason (no agent, no project, no `openssl`), never KO.

Without `TIMON_E2E_BASE` it starts the witness daemon (`orchestrator/tests/helpers/chrome-agents-witness.ts`), which has no agent and dies on a message: nothing is sent, and each scenario is limited to what the panel does by itself (the form, the marks, the picker, the bubble, the pairing). `watch`, `keep`, `teach` and `remote` run in full there; `group` and `control` are SKIP. Two limits, by design of the daemon: a watch on a local page can only be read by the person's Chrome (Timon's own reader refuses private addresses, so `/watches/:id/check` is checked for its 409 on a Chrome-read watch and its 422 `blocked_destination` on a private address, not for a real re-read); and the host permission of a site can only be granted by a click, so the scenarios that ask Chrome for it (`watch`, `teach`) press the button with real mouse events.
