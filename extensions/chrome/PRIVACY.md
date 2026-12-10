# Privacy

Timon for Chrome sends nothing to any server of ours, or to anyone but the Timon daemon running on your own
machine (loopback address). There is no analytics, no telemetry, no remote code and no third-party request.

## What is stored

- The pairing token and the daemon address, in `chrome.storage.local`, on this machine. "Sign out" removes
  them; revoking the pairing in Timon (Settings, Chrome extension) invalidates the token at once.
- Your site decisions ("always" / "refuse" per origin) for lent tabs, in the same storage.
- The last view of the Timon tab (agent names and looks, titles of running missions and tasks, one line of each waiting question or command, recent conversation titles, project names), in the same storage, only to paint the tab at once; it is ignored after a day or for another daemon, and **Sign out** removes it. Your choice to show the Timon tab on new tabs is stored there too.
- Whether you allowed Timon to read pages on all sites ("Allow on all sites" in Settings) is Chrome's own permission state, not something we store: switch it off in Settings, or in Chrome's extension settings, to take it back. It changes when Chrome asks, never when a page is read: that stays on your click.
- Your voice choices (dictation on or off, automatic reading), the settings of the selection bubble and the sites where it is on, in the same storage.
- The rules of suggested actions that you write yourself (page address pattern, agent, instruction), in
  `chrome.storage.sync`: Chrome copies them to your other signed-in browsers through your Google account. The
  default rules are part of the extension and are not stored.

- The profile's random key (`timon.agents.profile_key`), the "same settings in all my profiles" choice and the revision of the shared settings, in the same storage. The key only lets your own daemon recognise which browser profile this is; it is not a secret.
- With "same settings in all my profiles" on (the default), the mode, the ask-before-each-site choice, the javascript choice and the blocked sites are also sent to your own daemon, which keeps them for you so another profile starts from them. Nothing else of your settings (not the pause, not the approved sites) is shared.

## Voice

- Reading aloud: the text of an answer goes to your own daemon, which speaks it with its local speech service
  and returns the audio. Nothing leaves your machine.
- Dictation: the extension never records or sends audio itself. It asks Chrome's speech recognition to
  transcribe, and **Chrome may send your voice to Google's servers** for that: this is Chrome's behaviour, not
  something the extension controls. It is off until you accept the explanation card, and the "Voice" section of
  Settings turns it off again.

## What is read from a page

- To suggest actions, only the address and title of the active tab, compared with your rules inside the panel.
  They are not sent anywhere and the page itself is not read.

- Only when you click "Attach this page": the URL (without credentials or fragment), the title, and the
  selection or the visible text, cut at 50 KB. Password and payment fields and any form value are never
  read. You see the attachment and can remove it before sending. It goes to your local daemon, and from
  there to the agent backend you chose for that agent, as any message you write would.
- Only when you click "Compare" in the tab picker: the same, for each tab you ticked (two to ten), the pages
  together cut at 120 KB. The picker itself lists the address and title of your window's tabs, on this machine
  only. Nothing is read from a tab you did not tick.
- When you keep a page ("Keep this in Timon" or "Kept pages"): its URL and title, the selection Chrome hands
  the right-click entry, and the selection or text you choose to add with "Use my selection", with your note.
  You see and edit all of it in the form before pressing "Keep". It is stored by your local daemon, under
  your account, until you delete it; nothing is sent to an agent unless you ask one to summarize pages.
- Only for a tab you lend to an agent: its content, screenshots and the actions the agent asks for, for as
  long as you keep the tab lent, after the prompts described in `PERMISSIONS.md`. The history of those actions
  (steps, captures, the value a text field held before) stays in the extension's memory and is never sent; the
  report is a file you choose to save.
- Only when you press "Fill with Timon": the structure of the page's form (labels, types, options), never a value
  already typed and never a password, payment, one-time-code or identity field. The agent's proposal is checked in
  the panel and nothing is submitted.
- Only when you annotate a page: your comments and drawings, the selector, tag, visible text (never a field's value)
  and box of each element you pinned, and one picture of the visible tab when you send them to an agent.
- Only while you show Timon a journey: the clicks, keys, scrolling and typing you do in that tab, until you stop. The
  value of a password, payment or one-time-code field is never recorded; the steps are yours to edit before they
  are saved as a skill by your daemon.
- When you write to several agents or a project (`@Coder @Reviewer`), the same message and attached page go to each
  of them through your daemon, and the project's orchestrator may write one summary of their answers.

- Only for a page watch you create: the open page's address, title and detected prices to fill the form; then, for a watch
  read by your own Chrome, the watched text (the whole page or one element) read in a background tab on a site you allowed,
  and sent to your local daemon. The daemon keeps a 300-character excerpt of each reading, never the page. For a watch read
  by Timon, the daemon itself fetches the public page, without your cookies.

- Unless you switch **Autonomous agents** off (on by default): the name and account label you typed for this Chrome profile, the
  addresses of the sites the agents are on and how many tabs each has, to your own daemon. What an agent reads in its window
  (page text, outline, screenshots, the result of `javascript_exec`) goes to the agent that asked, through your daemon and
  the agent's model provider like any other tool result. So do the name, state, size and path on your computer of the files
  that agent's own pages downloaded or that it fetched with `download_file` (never your other downloads, nor another agent's).
  The same goes for what the agent asks about a page it works on: its console messages and its requests (address, method, status, size, timing, headers), with cookies,
  `Authorization` and anything that looks like a token, key, secret or password hidden before the agent gets them, and the answer's body only if you switched **JavaScript** on.
  The extension keeps this in memory only, for that agent's own tabs, and forgets it when the tab closes or you stop the agent.
  The extension also keeps a random key in its own storage and reports it
  to your daemon, which looks for it in this browser's profile folders on your computer to learn which profile this is, so it can
  open the profile when it is closed. The daemon reads the browser's profile list and the extensions' storage files for that key
  only, keeps the folder name it found, and sends nothing anywhere. Agents act with the sessions you are signed in to in that profile,
  except on sites you blocked, and never type in a password field. Nothing goes to any other server.
- Only when you use the right-click menu: "Ask Timon" shares the text you selected (or the link or image
  address you pointed at) and the page's address and title; "Capture an area" shares a picture of the zone you
  drew, taken from the visible tab. Nothing is sent until you pick an instruction.
- Only on a site where you turned on the selection bubble (Settings, then "Show Timon's bubble"; Chrome asks you
  for that site): the text you select there, when you press a button of the bubble. Password and payment fields
  are never read, and other text fields only if you switch on "Also in text fields".

The extension declares no content script and has no standing access to websites (a site you allow for a watch is read by your own Chrome, on that request only). The selection bubble is a
script registered for one site at a time, at your request; turning it off removes it and gives the access back.

## A Timon on another computer

If you connect the extension to a Timon that runs on another computer (a server), everything above that goes to "your
daemon" goes to **that Timon**, over HTTPS, at the one address you typed, and to nobody else: the attached pages, the
agents' commands and the content they read from this Chrome. Timon has no cloud and the extension sends nothing to the
project. That Timon learns the address you paired through and, for the audit log, the address your connection comes
from. The random profile key is **not** sent to it (it could not look it up anyway), and it never reads this computer's
browser folders. You can see the connection in the extension (Settings, Connection) and in the Timon app, and cut it
from either: **Disconnect** or **Revoke**.
