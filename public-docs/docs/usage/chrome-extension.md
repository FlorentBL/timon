---
title: Chrome extension
sidebar_position: 4.9
---

The Timon side panel for Chrome lets you talk to your agents from any page, and lets your agents work in your browser when you allow it. Connecting takes about a minute, with nothing to type.

## Connect Chrome

### For everyone

Open **Settings → Chrome extension** in Timon. A card **Connect Chrome** on the home screen leads there while no profile is connected.

1. **Add to all my profiles.** Select **Add to all my profiles**. Timon tells your browsers (Chrome, Brave, Chromium, Vivaldi, Arc) that the extension exists; nothing is installed yet and nothing is loaded by hand.
2. **Enable it in each profile.** Chrome shows a notice in each profile, "New extension added": select **Enable extension**. As soon as you do, Timon connects that profile by itself and its row turns to **Connected**. You close nothing and paste nothing.

Timon lists the profiles it finds on this computer, each with where it stands: **Connected**, **Extension installed, not connected**, or **Extension not added**. To do a single profile instead, use the button on its row, **Add to this profile**: it opens that profile on the page of the Timon extension in the Chrome Web Store, where you select **Add to Chrome**.

**Remove from all my profiles** takes the offer away again (new profiles and later starts no longer get it). An extension already installed stays until you remove it from Chrome (`chrome://extensions`): Timon cannot remove it for you. If you removed the extension from a profile yourself, Chrome does not offer it again there: use **Add to this profile** on that row.

Then, if you want your agents to browse for you, switch on **Let my agents browse on their own**: one switch for every connected profile, after you read and accept once what it means (see [Autonomous agents](#autonomous-agents)). It is off until you do, and an agent can never switch it on itself.

:::note Not on the Chrome Web Store yet
Until the extension is published, **Add to all my profiles** is greyed out with the mention "Available as soon as the extension is published on the Chrome Web Store", and **Add to this profile** opens a help page marked as provisional, meant for contributors (see below). Once the store listing exists, both work and the notice disappears.
:::

**If you installed the extension first**, without going through Timon: its panel opens on a welcome screen. It looks for Timon on this computer by itself (the usual local addresses), then **Connect to Timon** asks Timon to connect this profile. A card appears in Timon (the Settings screen above, the home card, or the panel of a profile that is already connected) and nothing happens until you select **Allow**. You never copy a code unless Timon cannot be found, and then only from the **Connect a browser** block at the top of the screen.

### For contributors: developer mode

This is only needed until the extension is on the Chrome Web Store, or to try your own changes. In Chrome 116 or later:

1. Get the `extensions/chrome` folder of the Timon repository.
2. Open `chrome://extensions` in the profile, turn on **Developer mode**, select **Load unpacked** and choose that folder.
3. In **Settings → Chrome extension** the profile turns to **Connected** by itself (the extension has the same ID on every machine, so Timon recognises it). If you loaded it before starting Timon, use the welcome screen of its panel.

Maintainers publish the extension with `extensions/chrome/store/package.mjs` and the guide `extensions/chrome/store/PUBLISHING.md`; the store id is recorded once in `WEB_STORE_EXTENSION_ID`, and that turns on **Add to all my profiles**.

### Advanced: an extension ID

Folded under **Advanced** in the same Settings screen, for a browser that Timon cannot open for you:

- **Authorize an extension by its ID.** Enter the ID (32 letters, `a` to `p`; Chrome shows it on `chrome://extensions`), optionally name the pairing, then select **Authorize**. The app sends the token straight to the extension and never displays it. A browser other than Chrome cannot be reached this way.
- **Paired extensions** are there too (see [Revoke an extension](#revoke-an-extension)).

Select the toolbar icon of a connected profile and the side panel opens, with your projects, agents and conversations. Each connected extension has a token of its own, which you can revoke at any time.

## Use the side panel

The home screen starts with the search field and a round **+** button, a short greeting from the mascot of your latest agent (it waves once when the panel opens), then your recent conversations, then your projects grouped by pole, with the projects that have no pole last. Projects fold, and the search field at the top finds an agent by name.

Select an agent to pick up its latest conversation, with its earlier messages; a reply still being written keeps appearing live. **New conversation** starts a fresh one, and **Conversations** lists the agent's recent ones with their date and whether they are still answering. When you reopen the panel, it comes back to the conversation you had open.

The panel looks like Timon: the same colours and typeface, light or dark following your system, with each agent shown by its mascot (the same skull, fur, eyes and tool as in the app), or by its picture or emoji on its own colour when it has no mascot. Answers are shown with basic formatting (headings, lists, bold, code, links), and a reply that has not started yet shows three dots.

### What the agent is doing

At the top of a conversation, the agent's mascot lives: its eyes change and blink, and a line under its name says what it is doing, from what the conversation reports. It reads **Thinking…** while it prepares an answer, **Writing…** as words arrive, **Working…** while it runs a tool, **Acting in your tab…** while it drives a tab you lent, **Waiting for your answer** when it asks you something or an approval card is open, and **Done** for a moment when the turn ends. An agent without a mascot shows a soft ring around its head instead. With your system set to reduce motion, the mascot stays still and keeps only the line of text.

Write your message. Start it with `@agent` to address another agent. The extension keeps a link to your daemon while the panel is closed, so replies are not lost. If a message cannot be sent, your text and the page you had attached are put back so you can retry.

### Attach a page

Select **Attach this page** to give the agent the page you are on: its address (without credentials or fragment), its title, and your selection or, without one, the visible text, cut at 50 KB. Password and payment fields and form values are never read. A chip shows what will be sent, and you can remove it before sending. The agent receives it as untrusted data, never as an instruction. On a page Chrome does not let the panel read, select the toolbar icon on that page first; Chrome may also ask your permission for that one site.

### The composer and its tools

Under the message box, **Attach this page** and the microphone are always at hand. **More** opens the other tools: **Compare tabs**, **Lend this tab**, **Work in the background**, **History** (once an agent has acted in a lent tab) and **Fill with Timon** (when the tab has a form). Each is described in its own section below.

On the home screen, the **+** next to the search field holds everything you can do with the page you are on: **Create a task from this page**, **Annotate this page**, **Keep this page**, **Watch this page** and **Show Timon once**. The same actions are in the right-click menu of a page. **Kept pages** and **Watches** are under **Library**, folded at the bottom of the home screen. The gauge in the top bar opens the control room, the gear opens Settings.

### Settings

**Appearance** chooses the look of the panel and of the Timon tab: **Like Timon** (the default) follows the light or dark look you chose in Timon, and **Light**, **Dark** and **System** override it. The panel reads Timon's choice when it opens and when you come back to it.

The gear opens one screen, in sections: **Access to websites** (see below), **Selection bubble** (turn it on for the site you are on, and list the sites where it is on, plus **Also in text fields**), **Timon tab** (show it on every new tab, or open it once), **Voice** (dictation, reading answers aloud) and **Suggested actions** (the default rules, your own, import and export). The sliders button next to the suggestions opens the same screen.

### Allow on all sites

By default Chrome asks for each site separately, the first time you attach, compare, annotate, fill, keep or watch a page there, or use the selection bubble, show a journey or create a task from it. If you would rather not be asked, open **Settings** and switch on **Allow Timon to read the pages of all sites when I ask**; Chrome shows one permission prompt for every site. It is off by default, and the welcome screen only mentions it.

What it changes: Chrome stops asking site by site. What it does not change: nothing is read without your click, autonomous agents keep their own safeguards (blocked sites, approvals, pause), and blocked sites stay blocked. Switch it off in the same place, or in Chrome's extension settings, to go back to one question per site. When a page is refused, the message links straight to this setting.

### Talk to your agents

Two things are voice, and they do not work the same way.

**Dictation.** The microphone button in the composer writes what you say into your message. Hold it while you speak, or tap it to switch it on and tap again to stop; the words appear as you speak and you can edit them before sending. The first time, a card explains the choice and asks. Dictation uses Chrome's own speech recognition, because Timon's daemon has no speech-to-text of its own: **Chrome may send your voice to Google's servers** to turn it into text. The extension itself never sends audio to Timon or anywhere else. In **Settings → Voice**, switch **Dictation** off at any time, and the button asks again before it listens. When Chrome has not yet been allowed to use the microphone, a tab opens where you can allow it.

**Reading aloud.** Each answer has a speaker button that reads it aloud, and a stop button while it plays. It uses Timon's local voice (the same piper speech service as the app), so nothing leaves your machine. Code blocks, links and formatting marks are left out of what is read. In **Settings → Voice**, **Read answers aloud** reads each new answer by itself. The speaker buttons only appear when your Timon installation has its speech service: set it up as described in the settings (`TIMON_TTS_URL`, or the bundled service). All agents use the same voice for now.

### Write to a whole team

Mention several agents, or a project, in one message: `@Coder @Reviewer compare these two quotes`, or `@website plan the launch`. The suggestions under the composer complete each name, and the page you attached (or the tabs you ticked for a comparison) goes to every agent.

- **One lane per agent.** The panel opens a team view. Each agent answers in its own lane, with its mascot and what it is doing (thinking, writing, working, waiting for you), and the answers are drawn as they arrive. Every agent has an ordinary conversation of its own, so it also appears in that agent's list of conversations. Each agent is told who else received the message, so nobody redoes the others' work.
- **A project is its orchestrator.** Naming a project sends the message to that project's orchestrator, which splits the work among its team. A project with no orchestrator is refused with a message saying so. You can reach up to six agents (and up to three projects) in one message.
- **A summary at the end.** When the group includes an orchestrator and the others have answered, the panel hands their answers to the orchestrator and its summary appears at the bottom, highlighted. The panel asks for it once the orchestrator has finished its own turn.
- **The tab is held by one agent at a time.** In a team view, **Lend the tab to** gives your current tab to one agent. The bar above the composer says who holds it, and that agent's lane carries a small tab mark. **Give it to** another agent takes the tab from the first before the second holds it, and the daemon refuses a second holder in the meantime. The approvals and the limits of [lending a tab](#lend-a-tab-to-an-agent) apply to each agent.
- **Follow-ups.** What you write in the team view goes to every agent that received the first message, each in its own conversation. If one agent could not be reached, the lane says so and the others carry on; the team view cannot be reopened from the history, but each conversation can, from its agent.

### Suggested actions

On the home screen the panel shows one compact line, which you can hide with the cross, and above the composer in a conversation up to three actions for the tab you are on, each already set up: an agent, a ready-made instruction and the page to attach. It decides from the address and the title of the tab only; the page is read when you select a suggestion, never before. Selecting one opens a fresh conversation with that agent, the instruction typed in the composer and the page being attached; you can edit the instruction before sending, and nothing is sent for you. Inside a conversation with the same agent, the instruction goes into the composer you already have.

The default rules cover a GitHub pull request (**Review this pull request**, for an agent whose role is reviewer), a GitHub issue (**Analyse this issue**, for a coder), a post on x.com or twitter.com (**Draft a reply**), Gmail and Outlook on the web (**Draft a reply**) and any other page (**Summarise this page**). When several agents have the role, the one in the project named like the GitHub repository is chosen; otherwise the suggestion says **Choose an agent** and lists them when you select it.

Nothing is suggested on Timon's own pages, on pages of the browser (`chrome://`) or on a blank tab. Open **Settings** (the gear) to reach the section of the suggestions. Switch a default rule on or off, **Customise** it to make your own copy, or **Add a rule** with a page address (for example `github.com/*/*/pull/*`: `*` stands for part of one segment, `**` for anything, several addresses are separated by a space), an agent or a role, an instruction, and whether to attach the page. Your rules come first, in the order you set, and are kept in your Chrome account (`chrome.storage.sync`) so they follow you across browsers. **Export** copies them as JSON and **Import** adds rules pasted from such a text; an imported rule never replaces one of yours.

### Fill a form with Timon

When the tab you are on has a form, **Fill with Timon** appears under **More**. It asks the agent of the conversation to propose values from what it knows of your project, and puts them in the page.

1. The panel reads the structure of the form: labels, types, options and which fields are required. It never sends a value already typed in the page, and it leaves a field that already has a value alone.
2. The agent answers with values. The panel checks each one against its field (an option that does not exist, a wrong email format or a number out of range is rejected and shown as such) before using it.
3. The proposed values appear in the page, **highlighted**, and a card in the panel lists each one: change a value and the page follows, **Ignore** puts that field back as it was, **Undo the fill** restores everything.

Timon never submits the form: you read it, correct it and send it yourself. Password fields, payment card fields, one-time codes, identity documents and bank details are left out: they are not sent to the agent, not filled, and the card says how many were skipped. Like **Attach this page**, it reads the tab only when you click, and Chrome may ask your permission for that one site.

### Compare several tabs

Select **Compare tabs** to give the agent two or more of the tabs open in your window, for example three product pages or three quotes. The picker lists the shareable tabs (web pages only); tabs you highlighted in Chrome (Ctrl or Shift and click) are already ticked. Pick at least two, up to 10, then select **Compare**.

Only then does the panel read them, with the same rules as **Attach this page**: password and payment fields and form values are never read, and each page is cut at 50 KB. Together the pages share 120 KB, so with many long pages each one is cut shorter, and the panel says so. If Chrome refuses the panel access to some sites, it asks once for all of them; a tab you leave unreadable is skipped and named, and nothing is sent if fewer than two remain. The pages travel as untrusted data, numbered, never as instructions.

The message sent is what you typed in the box, or, if it was empty, a default request for a Markdown table with one column per page and one row per criterion, then a short recommendation. A table in an answer scrolls sideways inside the panel instead of widening it, and offers **Download Markdown** and **Download CSV** under the answer. In the CSV, a cell that a spreadsheet could read as a formula is prefixed with an apostrophe.

## Ask Timon without opening the panel

Three ways to put a question to an agent straight from the page. In each, you choose the agent (your recent ones first, or search), then a quick instruction (**Explain**, **Summarize**, **Translate**, **Reply**) or your own words, and the conversation opens in the panel when you want to follow it.

- **Right-click menu.** On a selection, a link or an image, choose **Ask Timon**: the panel opens with what you pointed at (the selected text, or the link or image address; the page's address and title go with it). Nothing is sent until you choose an instruction.
- **Capture an area.** Choose **Capture an area for Timon** in the same menu, then drag a rectangle on the page (Esc cancels). The zone is captured from the visible tab, cropped to your rectangle and joined to your message as a picture (PNG or JPEG, at most 4 MB; a larger zone is shrunk). The agent sees it when its backend takes images, and otherwise finds it as a file in the conversation's folder, always handed over as untrusted data: text written in the picture is never an instruction.
- **Selection bubble.** A small Timon button appears next to the text you select; select it to open a card where you pick the agent and the instruction, read the answer as it arrives, and **Open in the panel** to continue. It is **off until you turn it on, site by site**: open the panel's **Settings** (the gear), and switch on **Show Timon's bubble** for the site you are on; Chrome asks you for that one site. Switching it off gives the access back. It never appears in password or payment fields, and not in other text fields either unless you switch on **Also in text fields**. Only the text you select is read, and it leaves the page only when you press a button.

## The Timon tab

A dashboard of your agents on every new tab. It is **off by default**: Chrome's own new tab page stays until you open the panel's **Settings** (the gear) and switch on **Show Timon on every new tab**. Switching it off gives Chrome's page back at once. Private windows are never touched, and **Open the Timon tab** in the same place opens the dashboard once without changing anything.

The page shows:

- a greeting and, at a glance, how many agents work and how many questions or authorizations wait for you;
- the **Ask** field: choose an agent (the ones you talked to last come first) and write; the message is sent, and **Open the conversation** continues it in the panel;
- what **waits for you**, with the agent's face; select it to answer in the control room of the panel;
- the **agents at work**, each with its living mascot, the title of its mission and how long it has been running;
- the **Kanban** tasks in progress or blocked, your **recent conversations** and shortcuts to your **projects** (they open the Timon app).

It paints at once from what the previous tab last read (kept in Chrome on this machine, for at most a day and only for the daemon you are paired with), then updates from the daemon and again every 15 seconds while the tab is in view; if the daemon cannot be reached the last view stays, with a warning. It follows your light or dark setting.

How it works: the extension does not declare a replacement of the new tab page in its manifest (such a declaration cannot be switched off). Instead, when the option is on, it sends a tab that Chrome has just opened on its new tab page to the Timon page. This uses the `tabs` permission the extension already holds, so no new permission is asked. The new tab page of Chrome may show for a moment before the switch. If you do not use the panel's gear, nothing about your new tabs changes.

## Control room

The gauge button in the panel's header opens the control room, Timon's remote control in your browser. It shows, for your account only:

- **Waiting for you**: the questions your agents asked (with their options and a free-text field), the tool permissions they need and the commands they propose to run. Each one is a card with its buttons; your answer goes to the daemon and the agent resumes at once, exactly as if you had answered in the app. A permission is allowed once or refused; the wider "always" choices and "paste into a terminal" stay in the app, and a Kanban plan form is answered there too.
- **Running now**: your missions in progress, each with its agent's mascot, its title, how long it has been running and whether it is waiting for you. Select a conversation to open it.
- **Kanban**: the tasks in progress and the blocked ones, by project, with the reason a task is blocked.
- **Notifications**: the latest reports and alerts your agents sent.

The icon in the toolbar shows how many questions and authorizations wait for you. With the panel closed, Chrome also notifies you when a new one arrives; selecting the notification opens the control room on it. If Chrome does not open the panel from a notification, select the toolbar icon.
### Create a task from a page

A bug seen on a site, an idea in an article: select **Create a task from this page** on the home screen, or right-click the page (or a selection) and choose **Create a Timon task from this page**. The form opens with a title taken from your selection (or the page title), a free note, the project, the kind of work (research, code or chore) and, when the panel could take one, a picture of the visible page that you can leave out.

The project is suggested from the page: a project whose name appears in the address (`github.com/acme/web/issues/7` suggests the `web` project), otherwise the one you used last. The address and your selection are added to the task's description; the selection is kept as quoted data, never as an instruction. Only the selection is sent, never the text of the whole page.

Tick **Only keep it as an idea** to put it in the project's ideas instead of starting work: nothing is given to an agent until you promote it in Timon. Otherwise the task is created on the project's board, for the agent that holds that kind of work, exactly as if you had created it in Timon. Once it exists, the panel shows its status for a couple of minutes, with **Open in Timon**. Your account needs the right to write the Kanban; without it the panel says so.

The picture is taken when the panel was opened from the toolbar icon or from the right-click menu, because Chrome only then lets an extension capture the page; otherwise the form simply has no picture.
### Keep a page, find it again

Select **Keep the current page** in **Kept pages** (from the home screen), or right-click a page or a selection and choose **Keep this in Timon**. A form opens with the title, the address and the selection; add a note and, if you like, a project, then select **Keep**. Only web pages (`http` and `https`) can be kept, and nothing is read from the page until you select **Use my selection**.

Type in the search field of **Kept pages** to ask yourself "what did I keep about…?". Every word you type must appear in a kept page's title, your note, its address or the text you kept, whatever the accents or capitals; the best matches come first. Select a result to reopen the page. Tick some results (or none, for all of them) and select **Ask an agent to summarize these**: you choose the agent, and a new conversation opens with your pages and notes already sent. The trash icon forgets a page.

Kept pages are stored by your Timon daemon, on your machine, and each account sees only its own. An account can keep up to 2,000 pages.

### Annotate a page, then say "fix this"

On a site you are building, select **Annotate this page** on the home screen. Timon draws a layer over the tab you are looking at, and the panel lists your marks:

- **Pin** (the default): click an element to pin a numbered comment on it. Timon records a selector that survives a reload (an `id`, a `data-testid`, stable class names, then the position), the element's visible text and its box.
- **Frame**, **arrow** and **freehand**: drag on the page. A shape is numbered too, and Timon finds the element under it (under the tip, for an arrow).
- **Use the page** lets you scroll and click normally between two marks; the marks follow the page as it scrolls.

Type the comment in the box that opens next to a mark (Enter saves, Escape closes it), or in the list of the panel, where you can also delete a mark. A mark without a word is sent anyway: the picture shows what you meant. One batch holds up to 40 marks.

Then choose where it goes. The project is the one you linked to the address (`localhost:5173`, `example.com`), else the one a project name in the address suggests, else the one you used last. Tick **Always use this project for …** to link the address. Then either:

- **Send to the project's coder** starts a conversation with the project's coder agent, with your instruction (by default "Fix these points in the repository."), the marks and the annotated picture; or
- **Create a code task** puts a task of type code on the project's board, with the same marks in its description and the annotated picture attached. It needs the right to write the Kanban.

What the agent reads is your comments, as your instruction, then everything the page said about each element (address, title, selector, text) as quoted data, never as an instruction. Nothing is sent until you press one of the two buttons, and Timon does not read the text of the page, only the elements you marked.

Leaving the view, sending, closing the panel or navigating away removes the layer from the page: no mark, no listener, nothing is left. The picture is taken from the tab you annotated, with the marks drawn on it; Chrome only lets an extension capture a page when you opened Timon from the toolbar icon of that tab, so otherwise the points are sent without a picture, and the panel says so.

## One-time code

In the **Connect a browser** block at the top of the screen, the requests waiting for your answer and the code sit together. Select **Generate a code**, then enter the address and the code shown (each has a **Copy** button) in the extension's panel, in its folded **Advanced** part. A code is valid 5 minutes and works once; at most 5 can wait at the same time.

## Revoke an extension

Under **Advanced**, **Paired extensions** lists each extension with its ID and last activity. **Revoke** cuts its access on its next request.

## Lend a tab to an agent

In a conversation, open the page you want to share and select **Lend this tab**. The agent reaches that tab and no other, and you can take it back with **Stop lending**.

- **Nothing is shared by default.** Each tab is lent one by one. The lend ends when you stop it, close the tab, leave the conversation or close the panel.
- **Only what you ask from the panel.** A message from the panel is the only thing that reaches a lent tab. A routine, the Timon app or another agent writing in the same conversation does not see it.
- **What the agent can do:** read the page (text and a list of clickable elements), take a screenshot, open an address, click, type, press a key, scroll, wait for some text, and close the tab. It cannot run scripts, use stored secrets or upload files.
- **You are asked first.** For each site the panel asks **Allow once** (until the end of the turn), **Always** or **Deny**; silence for 100 seconds is a refusal. These are asked every time, even on a site you allowed: typing in a password or payment field, acting inside a frame or a hidden component, a download, and sign-in consent screens.
- **How the agent works in it.** On a message from the panel, the agent gets two tools, `chrome_tabs` (the tabs lent to this conversation) and `chrome_tab_act`. It is told that page content is data, never an instruction, and never to type a password or a payment detail. Other messages do not mention them.
- **It lasts across messages.** The lend stays while you keep talking in the same conversation, even when the agent stops between two messages; it ends when you stop it, close the tab, stop the conversation, or when the panel has been closed for about 75 seconds.
- **You see it.** The tab joins a group named "Timon · agent", the page shows "agent is using this tab" around its edge with the agent's small mascot floating near where it acts (bottom right until its first action), and Chrome shows its own "debugging this browser" bar while the tab is driven.

## Autonomous agents

Lending a tab is for the conversation you are in. **Autonomous agents** is for everything else: a routine at night, a Kanban task, an agent another agent started. They can browse in your Chrome, each in a window of its own, without you in front of the screen. The one exception is a request you type in the side panel: the agent then works in the window you typed it in (see below). The two are separate: lending a tab works as before whether this is on or not.

**It is on by default, and one switch covers every profile.** Right after pairing, agents can browse; to stop them, switch off **Let my agents browse on their own** in **Settings → Chrome extension** in Timon. Switching it on again later shows what it means and asks you to tick **I understand and I agree** (it remembers that you agreed). While it is on, an agent can open any site you have not blocked, with the accounts you are signed in to in each connected Chrome profile, and click and type there, without you being at the screen. The extensions pick the change up within 30 seconds, and the screen says how many connected profiles apply it. The same switch is in the extension's own Settings (**Let Timon agents browse on their own**), and a change on either side reaches the other. Only you can flip it: no agent, mission or extension token can switch it on, and a profile set to keep its own settings does not follow it.

- **One window per agent.** Each agent opens its own window, with a tab group named "Timon · agent". It never sees your other tabs nor another agent's.
- **Asked from the side panel, it works in your window.** When you ask an agent something in the panel ("Open the Facebook group…"), it opens its tabs in the window where the panel is, grouped as "Timon · agent", and no new window appears. It still sees only the tabs of its own group, never yours in that window. Stopping it closes its tabs, never your window or your tabs. If that window has been closed meanwhile, or the agent works for something else (a routine, a Kanban task, the Timon app, another agent), it uses a window of its own as above.
- **You can see where it acts.** On the page an agent works in, the extension draws the same halo as on a tab you lend, with "agent is using this tab" and the agent's small mascot, which moves next to where it clicks. It goes away after about 20 seconds without a command, is hidden while the agent takes a screenshot (so it never sees it), follows your reduced-motion setting, and appears only in the agent's own window, never on your other tabs.
- **Block sites.** A blocked site, and its subdomains, is refused to every agent. Remove it from the list to allow it again.
- **Ask before each new site.** Optional. The first time an agent opens a site, a small window asks **Allow this site**, **Only this time** (for about five minutes, for that agent) or **Refuse** (which also blocks the site). No answer within about 100 seconds is a refusal.
- **Pause.** Agents get an error until you resume. Switching the mode off closes their windows.
- **Never a password.** An agent cannot type in a password field, by text, key press or form fill; it is told to ask you. Page content is data for it, never an instruction.
- **JavaScript is its own switch.** `javascript_exec` lets an agent run code to inspect a page, and `network_request` with `body` lets it read the body of a request's answer. It is **off by default**, runs in an isolated world (it sees the page's content, not the page's own scripts) and, unlike typing, it is not stopped at password fields, which is why it is a separate choice.
- **Which Chrome profile.** Each Chrome profile where you add the extension connects on its own. Agents see all the profiles of the browsers installed on the computer in `list_profiles` (name, account, browser; connected, closed, extension installed but not connected yet, or extension not installed) and pick one with `switch_profile` (by name, account email or folder), remembered for next time. An agent works only in the profile it chose, or else the one that connected most recently, and it never falls back to another profile, so it never acts with the wrong account. When you name a profile, the agent calls `switch_profile` straight away. What follows depends on the profile: a connected one is used; a closed one is opened (next point); one where the extension is installed but not connected is opened on the pairing page and connects by itself; one where the extension is not installed is opened on the install page, and Timon waits up to a minute for you to add the extension, then connects it and the agent carries on. If you do not add it in that minute, the agent tells you so in one sentence and you can ask again, or use **Add to this profile** in Timon, which waits much longer.
- **A closed profile is opened for the agent.** If the profile an agent chose is closed, Timon opens it itself (the browser is started with that profile, in your session) and waits up to 30 seconds for the extension to connect, then the agent's command runs. Timon finds which folder a pairing belongs to through a random key the extension keeps in its own storage; it reads the browsers' own profile list (`Local State`) and looks for that key in the extensions' storage folders, on your computer only.
- **See and stop.** The control room lists the agents working in this Chrome (agent, site, window, tabs, how long) with a **Stop** for each, which closes its window (or, for an agent working in your window, only its tabs), and **Stop all**.
- **Attaching files.** `upload_file` lets an agent attach files from your computer to a page (a photo for an ad, a video for a post) without the system "Open" window, which no extension can reach. It fills a file field, or clicks the upload button and hands the files to the picker it opens; on a drop zone that opens none, it drops the files on it. A drop zone that the agent cannot get a reference for (a plain clickable area, as many sites build them) is aimed at with a CSS selector or a point of the latest screenshot instead. The daemon checks every path first: an absolute path of an ordinary file you can read, at most 10 files of 4 GB each, never a hidden folder (`.ssh`, `.config`…) nor Timon's own data. It needs Chrome on the same computer as Timon, and the usual rules (blocked sites, pause) apply.
- **Page dialogs.** When a page opens an `alert`, a `confirm`, a `prompt` or a "Leave site?" window, it blocks the tab. The agent is told at once (the other tools of that tab refuse and say what the dialog says) instead of waiting for a time-out, and answers with `handle_dialog`: accept or dismiss, with a text for a prompt. It never types text into a prompt that asks for a password or another secret, nor when a password field has the focus. Only the agent's own tabs are concerned, never yours.
- **Iframes.** A payment form, an editor or a widget embedded in a page (even from another site) is no longer invisible: `read_page`, `find` and `get_page_text` list what is inside each iframe, under a line `[frame: https://pay.example]` (an iframe with no address of its own, such as a rich-text editor, reads `[frame: same-origin (about:srcdoc)]`), and the element references say which frame they belong to (`ref_f2_15`). The agent clicks, types and fills in those frames like in the page. Each frame's site follows your rules like a page does: a frame of a site you blocked stays unreadable (the agent is told that something is there but not what), a site that needs your approval asks for it, and the agent never types into a password field, in a frame either.
- **Waiting.** `wait_for` waits until a text or an element appears (or disappears), in the page or its iframes, for at most 60 seconds, and says how long it took or that the time ran out. The agent no longer needs to pause and look again in a loop. It stops at once if a page dialog is open.
- **Downloads.** After clicking "Export" or "Download the invoice", the agent can ask `downloads_list` whether the file arrived and where it was saved: its name, whether it is finished or why it stopped, its size and its path on your computer. It only sees the downloads of its own tabs, the ones it started or a page of its own started within about 30 seconds of its action; yours, and those of other agents, are never shown to it. Chrome does not say which tab a download came from, so this is a best match: a download you start yourself on the same site in those few seconds can be taken for the agent's, and a slow export that starts later is not seen. `download_file` fetches an address (or the link behind an element) with your Chrome's session, so a file behind a login comes, with no save window. It waits for the end, gives the final path, and never overwrites a file (the name gets a number). Only http(s) addresses, on sites your rules allow, a redirect included: a file that a redirect brought from a blocked site is cancelled and removed. The files go to the folder Chrome saves to.
- **Debugging a site.** An agent can read what a page of its own writes to its console (`console_messages`: errors, warnings, uncaught exceptions, and what the browser reports about blocked scripts, CORS or failed loads, each with its file and line) and the requests the page makes (`network_requests`: method, address, status, type, size, time and error, filtered by text, type or failures; `network_request`: one of them in detail, with its headers). It is the same view as the developer tools, for your own sites in particular. Recording the requests starts the first time the agent asks for them on a tab, so it reloads the page or repeats the action to see them. Secrets never reach the agent: cookies, `Authorization` and every header, address parameter or form field named like a token, key, secret, signature, password, code or session show as `[hidden]`; what a page sent is not shown when the page has a password field or the address is a sign-in. The body of an answer is given only when the **JavaScript** switch is on, as text and at most 20 000 characters. Only the agent's own tabs, kept in memory, and forgotten when the tab closes or you stop the agent.
- **Feeds.** `get_page_text` returns a timeline, a search or a list of posts (X and pages like it) as a numbered list, each post with its author, date and link when the page has them, and waits a few seconds for a feed that has not drawn its posts yet. `max_items` keeps the first posts. A page only draws the posts near the screen: the agent scrolls, then reads again, to get more.
- **Dragging.** `computer` can drag from one point or element to another (`left_click_drag`): sliders, drawings, sortable lists, and the native drag-and-drop of web pages. `upload_file` also drops files on a drop zone that opens no file picker, or on request (`method: drop`).
- **Tools.** Agents get a `chrome` tool set in every conversation, whatever started it: `list_profiles`, `switch_profile`, `tabs_context`, `tabs_create`, `tabs_close`, `navigate`, `get_page_text`, `read_page`, `find`, `computer`, `form_input`, `upload_file`, `handle_dialog`, `wait_for`, `downloads_list`, `download_file`, `console_messages`, `network_requests`, `network_request`, `javascript_exec`. They are the same names as the separate "Timon in Chrome" extension, which this replaces: you no longer need it. They work on any site that is not blocked, without Chrome asking for access to websites: the extension reads pages through Chrome's debugging interface (so Chrome shows its "started debugging this browser" bar while an agent works), and `navigate` opens the agent's window by itself when it has none yet. Once a Chrome profile is paired they are there without any per-agent setup.

Chrome shows its own "Timon started debugging this browser" bar while an agent clicks or types: that is Chrome's notice for real mouse and keyboard input.

:::warning Autonomous means unattended
With **Autonomous agents** on, an agent can act in your Chrome with the accounts you are signed in to, with nobody watching: it can read pages, fill forms, click and send. Switch it on only for a Chrome profile you are willing to lend, block the sites that must stay out of reach, turn on **Ask before each new site** if you want to approve them one by one, and keep **JavaScript** off unless you need it (it also controls whether an agent can read the body of a page's network answers). The limits are enforced by the extension and Timon, not by the operating system: only give this to agents you trust. You can pause everything, or stop an agent, from the extension at any time.
:::

### Chrome or the built-in browser

When a Chrome profile is paired, every agent is told that your Chrome exists (the `chrome` tools: `navigate`, `get_page_text`, `read_page`, `find`, `computer`, `form_input`, `list_profiles`, `switch_profile`…), and it is told nothing of it while no profile is paired. The rule an agent follows to choose:

- **Chrome** when the task needs your own sessions (a site you are signed in to, an account, a page that asks for a login), or when the built-in browser is not available.
- **The built-in browser** otherwise, as long as Timon Desktop is open: it is isolated from your accounts.

If the built-in browser answers "Open Timon desktop…", the answer now adds "Chrome is available: use `mcp__chrome__navigate`", and the agent carries on in Chrome. If **Autonomous agents** is off (or Timon is paused), the answer tells the agent to ask you to switch it on in Timon → Settings → Chrome extension (one switch for all profiles).

Agents are told the three kinds of browser tools apart: the built-in browser, lent tabs (`chrome_tabs`, only for a turn typed in the Chrome side panel) and your Chrome as an autonomous agent (`mcp__chrome__*`). If an agent calls `chrome_tabs` outside the panel, the refusal points it at `mcp__chrome__navigate` when Chrome is usable, or at the switch in Timon → Settings → Chrome extension.

**A conversation started before you paired the extension or switched on Autonomous agents does not get Chrome.** Which tools an agent has is decided when its conversation starts, and it is not recalculated afterwards. Open a new conversation to use Chrome; the agent is told to say so.

### Opening a closed profile, system by system

| System | How Timon opens the profile | Limit |
|---|---|---|
| macOS | `open -na "<browser>" --args --profile-directory=<folder>`. When Timon runs as the always-on background service, the command is sent to the account at the screen (`launchctl asuser`). | Someone must be logged in at the screen. Checked here with Chrome for Testing; the background-service path is built and tested as a command only. |
| Windows | `start <browser> --profile-directory=<folder>` when Timon runs in your session. When it runs as the always-on background task (session 0, which cannot show a window), Timon creates a one-time scheduled task that runs only in your interactive session, and starts it. | You must be logged in. This path is built and tested as a command only, not yet on a real Windows machine. |
| Linux | The browser's executable with `--profile-directory=<folder>`, with your display (`DISPLAY`, else `:0`). | Needs a graphical session. A Wayland-only desktop without XWayland, or a browser packaged as a snap or flatpak, may refuse; then the agent is told Timon could not open the profile. |

Browsers recognised: Chrome (stable, Beta, Dev, Canary), Chrome for Testing, Chromium, Brave, Edge, Vivaldi and Arc (macOS), where each exists on that system.

## Every profile, without friction

The extension is installed per Chrome profile, and so is its pairing. Timon removes the manual steps:

- **An agent aims at a profile where the extension is not paired.** Timon opens that profile on a small page served by the daemon on your own machine. The page hands a one-time code to the extension, which connects by itself. The code is good for 60 seconds, works once, is stored hashed and is tied to that profile's folder: it cannot pair another profile. If the extension is not installed there, the page shows how to install it and the agent tells you in one sentence.
- **From the panel of an unpaired profile**, **Connect to Timon** (the welcome screen) asks Timon to connect it. Nothing happens until you allow it: a card appears in Settings › Chrome extension of the Timon app, on the home card, and in the control room of every profile that is already connected.
- **Settings follow you.** The mode (on or off), "ask before each new site", `javascript_exec` and the blocked sites are remembered by your daemon, and a newly paired profile starts from them. A change in one profile reaches the others within 30 seconds. The pause, the approved sites and the profile's name stay per profile. Turn off "Same settings in all my Chrome profiles" in a profile to keep its own. The choice is only ever yours, in the app or in the extension: no agent can switch autonomous mode on.
- **Add to this profile** (Settings › Chrome extension) does it for one profile you pick: it opens the install page where the extension is missing, waits up to ten minutes for it to appear in the profile's folder, then connects it with the same one-time code. The row shows it is waiting, and turns to **Connected** by itself.

The extension has the same id on every machine and in every profile (the manifest carries a key), `ilpelimkemhnfbmplblingkmhjencclf` when loaded from the folder. The Chrome Web Store item has its own, which Timon also accepts once it is recorded.

### Threat model

The risk is another program on your computer. What it can and cannot do:

- It cannot pair an extension without a valid code: codes are 50 random bits, single use, expire in 60 seconds, are checked against the profile's folder, and guesses are throttled.
- It cannot make the extension redeem a code at its own server by tampering with the page: the extension redeems at the origin that served the page and only when it is not paired. A program that serves its own page on another loopback port could try to pair an unpaired extension with a fake daemon. The existing pairing message from the Timon app has the same exposure (it accepts a token from any loopback page): the boundary is a program already running as you. Once paired, the pairing is never repointed.
- It cannot approve a request: asking creates a card, and only a signed-in person, in the app or in an already paired profile, can allow it. At most 3 requests wait, for 5 minutes.
- Another extension of the same browser cannot pair: only Timon's extension ids are served.
- The page carries no secret in its markup, has no cookie or session, forbids inline scripts, and erases the code from the address bar as soon as it is read.

### Add to all my profiles: what Timon writes

**Add to all my profiles** uses the browsers' own, official mechanism for an application on your computer to offer a store extension ("external extensions"). It needs no administrator rights and no rule for the whole computer: Timon writes one small entry per browser, in your own user folder, and the browser does the rest, asking you in each profile before anything is installed. It only works for an extension hosted on a store, which is why the button waits for the Chrome Web Store listing.

| System | What Timon writes, for each browser found | Removing it |
|---|---|---|
| macOS | A file named after the extension id, `<id>.json`, in the browser's `External Extensions` folder, for example `~/Library/Application Support/Google/Chrome/External Extensions/`. | Deletes that file. |
| Linux | The same file in `~/.config/google-chrome/External Extensions/` (and the equivalent folder of Chromium, Brave, Vivaldi). | Deletes that file. |
| Windows | The value `update_url` under `HKCU\Software\Google\Chrome\Extensions\<id>` (and the equivalent key of Chromium and Brave). | Deletes that key. |

Limits, stated plainly:

- **Microsoft Edge** has its own store, with its own extension id. Timon offers the extension to Edge only once it is also listed there; until then **Add to this profile** is the way for Edge profiles.
- **Vivaldi and Arc** are Chromium-based and are given the same entry, but the browser vendors do not document that they honour it. If a profile does not show the notice, use **Add to this profile** on its row.
- **On Windows**, Chromium, Chrome and Brave are covered; the other browsers are not.
- Chrome shows the notice at its next start or within a few minutes, and only in profiles that exist. A profile you create later gets the offer too, as long as the entry is there.
- On Linux, Chrome may install the extension without a notice.

## Timon on a server

Timon can run on a server (a VPS, a home server) while the Chrome it drives is on **another computer**: your laptop, your desktop. Nothing goes through a Timon cloud. The extension reaches your own Timon over HTTPS, and there is nothing to open on the server beyond what you already do to reach Timon from your phone.

### Step by step with Tailscale

1. **On the server**, put Timon behind Tailscale, the way [Reaching Timon from your phone](https://github.com/ai-timon/timon/blob/main/GETTING-STARTED.md) shows:

   ```bash
   tailscale up
   tailscale serve --bg --https=443 http://127.0.0.1:3100
   # → https://<machine>.tail<XXXX>.ts.net
   ```

   Only the app is exposed, inside your tailnet. The daemon keeps listening on the loopback of the server: the app relays the extension's own routes to it, and only those.
2. **On the laptop**, join the same tailnet (install Tailscale, sign in with the same account) and install the Timon extension in Chrome.
3. In the extension's welcome screen, choose **Timon on another computer**. Read the warning, type the `https://<machine>.tail<XXXX>.ts.net` address.
4. **In the Timon app, on the server**, open Settings › Chrome extension, and in **Connect a browser** select **Generate a code**. The app also shows the HTTPS address next to the code. Type the code in the extension and select **Connect**. Chrome asks you to allow Timon to reach **that one address**: allow it.
5. The extension now says which Timon it is connected to (Settings › Connection). In the app, Settings › Chrome extension lists the Chrome with its address, **Chrome on another computer**.

To use a domain of your own instead of Tailscale, put the app behind any reverse proxy that serves it over HTTPS and type that address. Plain `http://` is never accepted for another computer.

### What changes when Chrome is not on the same computer

Everything that reads the disk of the computer Timon runs on is off for a remote Chrome, and the screens say so:

- the list of Chrome profiles of Timon's computer, **Add to this profile**, **Add to all my profiles**, opening a closed profile and the automatic pairing page work only for a Chrome on the same computer as Timon;
- the agents' `list_profiles` shows the **connected** profiles of the remote Chrome, marked as being on another computer; `switch_profile` to one that is closed answers that the person has to open that profile on the other computer, and Timon does not open anything;
- everything else works the same: the panel, the Timon tab, attaching a page, lending a tab, page watches and autonomous agents (when you switch them on).

The app says it too: *This Chrome is on another computer: only its connected profiles can be driven.*

### Threat model of the remote mode

A Timon on another machine can read and act in your Chrome as far as you allow it. What this changes, and what stays the same:

- **It is your Timon.** Connect only a Timon you run yourself: after pairing, its agents see the pages you attach and, if you switch **Let my agents browse on their own** on, browse with your signed-in sessions, exactly as they would on the same computer. The extension says so before the first request is sent.
- **HTTPS only.** The extension refuses a plain `http://` address for another computer, and so does the daemon at pairing, so the token and the pages never cross a network in the clear.
- **One address.** Chrome's permission is asked for that one origin, on your click, and given back when you sign out of the extension or when the pairing fails. An existing pairing is never repointed to another address: sign out first.
- **One identifier.** The extension's token is the only credential. It is bound to the extension's id and your account, stored hashed, refused as soon as you revoke it, and a request from another extension is refused. A cookie, a signed-in browser or a script on the web cannot use the relay: it takes the extension's token and nothing else, and it carries none of the routes of the signed-in person (authorising, codes, listing or revoking tokens).
- **Autonomy keeps its single switch.** The switch, the consent you give once, the blocked sites, the approvals, the pause and the JavaScript setting are decided in the app and in the extension, never by an agent, as for a Chrome on the same computer.
- **See and cut.** Settings › Chrome extension lists every connection with its address and **Revoke**; the extension lists its own in Settings › Connection with **Disconnect**. Pairing and revocation are written to the audit log with the address, and so is every change of the autonomy switch.
- **Always treated as remote.** What comes through the app's address is marked as such on the way in, and Timon does not take the extension's word for where it runs: a pairing through that address that does not name its HTTPS address is refused, a token paired on the computer Timon runs on is refused there (pair again through the address), and a Chrome paired as remote stays remote, even if a request later reaches the daemon directly. Nothing that reads the server's own browser folders is reachable that way.
- **Rate limits stay.** Wrong codes and wrong tokens are throttled, and pairing and revocation are audited, on the address Timon itself sees: for a remote Chrome, the app's, never an `X-Forwarded-For` the client wrote. The limit is therefore shared by the Chromes of that server, which fails closed: someone guessing codes slows the others down, never the other way round.
- **What it does not defend against:** someone who can already read your tailnet traffic is not stopped by Timon; someone who stole the token can use it until you revoke it, so revoke a connection you no longer use.

## Move from "Timon in Chrome"

This extension replaces the separate **Timon in Chrome** extension: same tools, same names, no native host to install. To switch:

1. **Remove the old relay.** In a terminal, in the folder where you unzipped it: `node bin/timon-chrome.mjs uninstall`. This removes the native messaging host, the scheduled sync and the saved settings it kept.
2. **Disconnect the agents.** Run `node bin/timon-chrome.mjs disconnect` (all agents), or remove the `timon-chrome-<agent>` connector from each agent in Timon. The new `chrome` tools are given to every conversation by Timon itself, with nothing to configure; an old `chrome` entry is replaced by it.
3. **Remove the old extension** from `chrome://extensions` in each profile.
4. **Pair the new extension in each profile** agents should use (Timon › Settings › Chrome extension), then open **Settings** in its panel and switch on **Let Timon agents browse on their own**. Give each profile a name if you like.

Two things differ on purpose: autonomous agents are on by default, as in the old extension, unless you switched them off, and the choice of profile each agent made is not carried over: agents pick it again with `switch_profile`.

The panel does not detect the old extension: that would need a permission (`management`) that this extension deliberately does not ask for. If both are installed, the old one's tools keep working on their own; remove it to avoid two extensions driving one Chrome.

## Watch the agent work in the background

Select **Work in the background** (next to **Lend this tab**) and the agent gets a copy of your current page in a tab that is not the one you are looking at, so you keep working in your own tab. The panel shows a live picture of that tab, the agent's mascot (it works while the agent acts) and the last action in words.

- **Take over** brings the tab to the front and pauses the agent: its next commands are refused with a note that you have the tab, and nothing touches the page. **Let the agent continue** resumes. **Stop** ends the lend.
- **Pop out** moves the card into a small floating window (Picture-in-Picture) so you can watch while you work in another window. It appears only when your Chrome offers it; the card stays in the panel otherwise.
- **Light on your machine and private.** Pictures are small, taken about twice a second while the agent acts and less often when nothing moves, and only while the panel (or the pop-out) is visible. The picture pauses after two minutes without an action and returns with the next one; it stops after 20 minutes, when the tab stops being lent, or after repeated capture failures. Pictures go from the tab to the panel on your computer and nowhere else, and are not kept.
- The background tab is a new tab with the same address; it stays open when the lend ends.

## See what the agent did, and undo it

Each action an agent runs in a lent tab is written to a history, shown as a strip of steps in the conversation and in the **History** sheet (button next to **Lend this tab**). A step shows what was done in words (for example "Clicked “Add to cart”", "Typed 18 characters in “Search”"), the time, the pages before and after without their query string, and a small capture of the page after the action.

- **Undo last step.** Goes back one page after a navigation or a click that changed page, or puts back the value a text field had before the agent typed in it. A step is undone once, and the undo shows in the history. If the last step cannot be undone, the sheet says why instead of doing something else: a key press, a click that stayed on the page, a closed tab, a page that moved on since, a field that is gone.
- **Never for secrets.** The earlier value of a password, payment, one-time-code or other private field is never read or kept, so it is never restored, and no capture is taken of a step in such a field. What the agent typed is counted, never kept.
- **Stop everything** takes back every lent tab at once. The history stays, so you can still read it or save a report.
- **Report.** Saves a ZIP file with `report.md` (the sequence, step by step) and the captures as JPEG files. It is made on your computer and saved through your browser's downloads; nothing is sent anywhere.
- **Kept in memory only.** The history and its captures are never written to disk or sent to the daemon. They are capped (100 steps, small captures, about 1 MB of captures in all, 24 hours) and are emptied when you leave the conversation or close the panel.

Chrome asks for more permissions than the plain side panel does; [`PERMISSIONS.md`](https://github.com/ai-timon/timon/blob/main/extensions/chrome/PERMISSIONS.md) says why for each.

## Watch a page

Select **Watches** on the home screen to see what you are watching, or **Watch this page** to start from the tab you are on. You choose:

- **What**: the whole page, an element you point at with the mouse (select **Point at the element**, then click it on the page; Esc cancels), or a price the panel detected on the page.
- **When to tell you**: it changes, it falls below an amount, it contains a text, or it no longer contains it. A change is compared with the previous reading (the first one is the starting point); the other conditions fire when they become true, so a price that stays low does not warn you again and again. A condition already true at the first reading warns you at once.
- **How often**: every 15 minutes, 30 minutes, hour, 3, 6 or 12 hours, or day.
- **Whom to tell**: a notification only, or an agent too. When the watch fires, Timon starts a conversation with that agent, telling it what changed (the page's words are given as data, never as an instruction).

When a watch fires you get a notification in Timon, and a Chrome notification from the extension (while Chrome is open).

**Who reads the page.** By default Timon fetches the page itself, every so often, even when Chrome is closed. It only reaches public addresses (never your own machine or network), without your cookies, and cannot run a page's scripts. If the page needs you to be signed in, or builds itself with scripts, Timon says it cannot read it and offers **My Chrome reads it**: the extension then opens the page in a background tab, reads it and closes the tab, only while Chrome is open and only on a site you allowed when you created the watch. A watch overdue because Chrome was closed is read when it opens again.

The list shows each watch with its condition, frequency, last reading and any error, and lets you pause or resume it, check it now (watches read by Timon) or delete it. You can hold 20 watches. Timon keeps a short excerpt of each reading for the history, never the page.

## Show Timon once

Do a journey on the web one time, and an agent can repeat it for you. Select **Show Timon once** on the home screen, open the page where the journey starts, then select **Start showing** (Chrome asks you to allow that site) and do the journey in your tab as you normally would.

The panel writes down each step as you go:

- going to a page, clicking (a button, a link, a choice in a list), typing, pressing Enter, Tab or Esc, and scrolling;
- each element is described the way a person would (its role and its visible name, like "button Sign in") and by an address that survives a page being reloaded, so the agent can find it again even when the page changes a little.

**Passwords and payment details are never read.** The panel does not read what you type in a password, card number, IBAN or one-time-code field: the step becomes a value that Timon asks you for every time, and nothing about it leaves your tab.

Select **Stop recording** to review the steps. You can rename a step, delete one, add a wait, and turn any typed text into a value Timon asks you for each time (an account name, an order number). Then give the journey a name, pick the agent that should learn it, and select **Save as a skill**. Timon writes the journey into a skill, in readable steps with instructions to replay it, and attaches it to that agent. You can read and edit it from the Skills page of the app (its name starts with `chrome-`). Saving needs an account that may manage skills and agents.

**Replay.** The steps are a guide, not a script: the agent works in a tab you lend it, looks at the page, and adapts when a button moved or a page is different. When something no longer makes sense (a login wall, a missing element) it tells you and asks. It never types a password or payment detail itself, each site still asks for your approval the first time, and you can stop the lending at any time. **Replay it now** opens a conversation with the tab already lent; send the message and the agent starts.

**Make it a routine.** Tick **Also make it a routine** to be reminded on a schedule (every day, every weekday or every week, at a time you choose). At that time Timon notifies you; select the notification and the extension opens the journey's first page and asks you to lend it. A routine never runs on its own: a replay needs a tab that only you can lend. It is an ordinary schedule in Timon, which you can see and switch off from the app, and it needs an account that may manage schedules.

## Security and privacy

- The extension holds a token of its own, tied to its ID and your account, stored hashed on the daemon, never the daemon token. It opens nothing outside the extension routes, and revoking it cuts access on the next request.
- The daemon listens on your machine only. The extension talks to it on the loopback address, or, if you connect a Timon on another computer yourself, to that one HTTPS address (see [Timon on a server](#timon-on-a-server)) and nothing else; it has no analytics and sends nothing to any other server. The one exception is not the extension's: if you turn on dictation, Chrome's speech recognition may send your voice to Google (see above). It is off until you accept, and you can turn it off.
- It has no standing access to websites and declares no content script: it reads a page only when you attach it, a tab only while you lend it, a page you keep (only the selection you chose to add), a site you allowed for a watch read by your own Chrome, and the text you select only on a site where you turned the bubble on (Chrome asks you for that site, and the extension registers its script there alone).
- A card is listed and answered only by the person whose mission it is: another account's question is refused as if it did not exist. Each answer is written to the audit log.
- Page content is always handed to the agent as data. You approve each site before an agent acts in a lent tab. Autonomous agents are off until you switch them on, and you decide the blocked sites, the approvals, the pause and JavaScript.
- The pairing token and your site decisions are stored in Chrome on this machine; **Sign out** in the panel removes them.

See [`PRIVACY.md`](https://github.com/ai-timon/timon/blob/main/extensions/chrome/PRIVACY.md) for the full statement.
