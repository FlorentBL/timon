# Justification of each permission (Chrome Web Store "Privacy practices" tab)

Paste each entry in the matching field of the dashboard. The long version, with what each feature does and what breaks without
it, is `../PERMISSIONS.md`; a test (`test/store-listing.test.mjs`) fails when a permission of the manifest has no line here.

Single purpose: let the person talk to their own Timon agents, which run on their computer, from the browser, and let those agents work in the browser when the person allows it.

| Permission | Justification |
|---|---|
| `sidePanel` | The conversation with the agents is shown in the side panel, beside the page. |
| `storage` | Keeps the pairing with the local Timon daemon, the person's site decisions and settings, in the browser. Nothing is sent anywhere but the local daemon. |
| `activeTab` | Reads the page the person is on only when they click "Attach this page" or use the context menu, never in the background. |
| `scripting` | Runs one function in a tab on the person's click (reading the page the person attached, the capture of an area, filling a form they asked for). Nothing runs on a site the person did not act on. |
| `offscreen` | Keeps the link to the local daemon alive while the side panel is closed, so waiting questions and agent commands arrive. |
| `debugger` | Lets an agent the person allowed click and type in the browser with real input events, only in the tabs it opened: in the person's window, grouped under its name, when the request comes from the side panel, otherwise in a window of its own. Chrome shows its own debugging notice while it does. Used only while autonomous agents are on (the default); the person can switch them off at any time. |
| `background` | Lets the extension check the local daemon for alerts (page watches, waiting questions) while Chrome is in the background. |
| `tabs` | Lists the tabs the person picked to compare or lend, and opens the tabs an agent works in. Reads titles and addresses only of tabs the person lent or the agent opened. |
| `tabGroups` | Groups the tabs an agent opens under its name, so the person sees which are the agent's and can close them together. |
| `notifications` | Tells the person when an agent waits for an answer or a watched page changed, while the panel is closed. |
| `downloads` | Stops a download an agent triggers in a lent tab until the person approves it. |
| `contextMenus` | The "Ask Timon" items of the right-click menu (ask about a selection, capture an area, keep a page, make a task). |
| Host access `http://127.0.0.1/*`, `http://localhost/*` | The local Timon daemon, the only server the extension talks to. |
| Optional host access `http://*/*`, `https://*/*` | Never granted at install. Chrome asks for one site at a time, on the person's click (a page the panel cannot reach, the bubble on a site, a page watch). The person can refuse or take it back. A Settings switch, **Allow on all sites** (off by default), lets them grant every site in one go to end those questions; pages are still read only on their click, and it can be switched off at any time. |

Remote code: none. The extension loads no script from the network; everything it runs is in the package.

Data use (the declarations of the dashboard): it handles page content the person attaches and their conversations with their own agents; all of it goes only to the person's own computer. It sells nothing, shares nothing with third parties, and uses nothing for purposes unrelated to the single purpose above.
