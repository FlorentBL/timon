---
title: Page
sidebar_position: 7
---

A page plugin declares `kind: "page"`, `client.slots: ["page"]` and a route such as `/example`. Register in `page` using that **same route as the key**.

The supplied `plugin-page` registers `/example` and opens `example.widget` as a list slot. Its component renders `Slot` for that name, allowing other widgets to fill the region. A page should not hard-code a private list of all possible widgets.

Opening the declared route reaches the app's catch-all and renders the keyed entry without rebuilding the app.

The product's routes are reserved, together with every path below them: `/chat`, `/settings`, `/kanban`, `/workflows/…` and the other pages of the app, even when the module that serves one is switched off. A manifest whose `route` falls under one is refused at install, and registering such a key in `page` throws. The `page` key must be a path starting with `/`. Pick a route named after your plugin, such as `/acme`; a route that only starts like a product word, such as `/kanban-pro`, is yours.

## Standalone apps

From API 30, a page can also be installed as an app of the person's system: a window of its own, without Timon's layout, with its own name and icon in the macOS Dock, the Windows taskbar or the Linux launcher. The window stays attached to the Timon running on that machine. Declare it with a `standalone` block next to `route`:

```json
"route": "/acme-mail",
"standalone": {
  "enabled": true,
  "route": "inbox",
  "defaultName": "Acme Mail",
  "icon": "app-icon.svg",
  "minSize": { "width": 480, "height": 360 },
  "permissions": ["notifications", "badge"]
}
```

| Key | Contract |
| --- | --- |
| `enabled` | Offered as an app; default `true`. `false` keeps the block without offering it |
| `route` | The page the window opens, relative to the plugin's `route`: `""` (the default) for the page itself, else one to six lowercase segments such as `inbox` or `inbox/unread`. A leading `/`, a host, a scheme, a backslash, `.` or `..`, a query, a fragment, `%`, a space or a control character is refused |
| `defaultName` | The name offered at install, which the person may change. It must be a file name on Windows, macOS and Linux: 1 to 64 characters and at most 240 bytes in UTF-8 (64 emoji are too long for a macOS file name), none of `< > : " / \ \| ? *`, no control character nor invisible mark (text direction, line separator, byte order mark), no space or dot at either end, not a name Windows reserves (`CON`, `NUL`, `COM1`…) |
| `icon` | Required. An SVG or PNG of the package, 256 KiB at most. A PNG measures 16 to 2048 pixels a side (512 × 512 reads well everywhere). An SVG is a drawing only: no script, event attribute, embedded content, entity or reference outside the file |
| `minSize` | Optional smallest size of the window, `{ width, height }` in pixels: 200 to 7680 wide, 150 to 4320 high |
| `permissions` | What the window may ask the desktop for, default `[]`: `notifications`, `badge` (a count on the icon), `tray` (an icon in the system tray), `alwaysOnTop`. See [Permissions of the window](#permissions-of-the-window) |

The block is strict: unlike the rest of the manifest, an unknown key in it fails the install, since everything it holds ends up on the person's system. It is read for `kind: page` only, and a manifest carrying it declares `apiVersion: 30` or later. Each person installs the app for their own account; the name and the logo they choose replace the defaults, and turning the plugin off leaves the app installed but unavailable until it comes back. The supplied `plugin-standalone-app` is a minimal template.

### In its window

The window shows your page alone, under a slim title bar with the app's logo and name: no navigation, no side rails, no widgets. Draw the page so it holds at your `minSize`, and keep its own navigation inside the page: the window's address is `/standalone/<id>`, not your route, so a page that reads `usePathname()` or links to its own sub-routes keeps that state in the page (a query string, local state) rather than in the path. The window handles what is not your page's business: while Timon does not answer it shows a reconnection screen and tries again by itself (a page already on screen stays mounted, the bar says it reconnects); a session that ended signs in again in the window and comes back to the app; an app whose plugin was turned off or uninstalled says so, with a button that opens Timon.

The page reaches its window with `useStandaloneApp()` from `@timon/ui` (API 30). It returns `null` everywhere else, Timon's own layout included, so the same page works in both places:

```js
import { useStandaloneApp } from '@timon/ui'

function Inbox({ unread, folder }) {
  const app = useStandaloneApp()
  useEffect(() => { app?.setTitle(folder) }, [app, folder])
  useEffect(() => { void app?.setBadge(unread) }, [app, unread])
  // …
}
```

| Member | Contract |
| --- | --- |
| `id`, `name` | The app's id (the one of its link `timon://app/<id>`) and the name the person gave it |
| `permissions` | What the manifest declared in `standalone.permissions` |
| `setTitle(title)` | What the window's title says after the app's name, such as the open folder; one line, 120 characters at most; `null` for the name alone |
| `setBadge(count)` | The count on the app's icon; `0` or `null` clears it. Needs `badge`. Resolves to `true` once shown |
| `notify({ title, body })` | A notification of the system under the app's name and logo; a 120-character title, a 500-character body. Needs `notifications`. Resolves to `true` once sent |
| `mailHandler` | In the desktop app only (`null` elsewhere): `get()` resolves to whether the computer's email links open in this app, `set(true)` asks the person to make it their email app, `set(false)` gives the links back. Both resolve to whether it is the email app afterwards |

A gesture the manifest did not declare resolves to `false` and sends nothing (see [Permissions of the window](#permissions-of-the-window)). In a web browser, `setBadge` and `notify` fall back on the browser's own badge and notifications where it offers them, after the person allowed them. The first notification of an app asks the person once, in the desktop app, whether the app may show them.

In the desktop app the window belongs to the app: a second launch brings it back rather than opening another, it remembers its size and place, and closing it leaves Timon running. A page of Timon your page navigates to, with `ctx.navigate` for instance, opens in a Timon window while the app's window stays on your page; a web address opens in the person's browser.

On macOS the installed app is an application of its own, in `~/Applications/Timon Apps`: its name and icon show in the Dock, the app switcher and the menu bar, and it opens from Launchpad or Finder too (Timon starts first when it was not running). Its window runs in a process apart from Timon's, signed in with the person's Timon session, but with a browser storage of its own: what your page keeps in `localStorage` or IndexedDB in the app is not what it keeps in a Timon window. Keep the state both need on your plugin's server side. A Timon update rebuilds the app at its next start.

`mailHandler.set(true)` never changes anything by itself: the desktop app shows its own dialog, and only the person's "Use" makes your app the email app of their computer. From then on an email link clicked anywhere opens your app's window with the link in its address, as a `mailto` query parameter (`/standalone/<id>?mailto=mailto%3A…`): read it when your page loads, open a new message from it (never send it), then remove it from the address so a reload does not open it again. Offer the setting only where `mailHandler` is not `null`.

### Permissions of the window

`standalone.permissions` is not `timon.permissions`: it does not reach the daemon, it says what the app's window may do on the person's desktop. What the window gets is what the manifest declares and the person allowed, checked by the desktop app at each call, never by your page:

| Permission | How it is granted | What it does |
| --- | --- | --- |
| `notifications` | Declared, then asked once per app, at its first notification (*Allow the app to show notifications?*). The answer is kept until the app is uninstalled; a refusal makes `notify` resolve to `false` | `notify()` shows a notification of the system with the app's logo; a click opens the app's window. In a browser, the browser's own notifications after its own prompt |
| `badge` | Declared | `setBadge()` shows a count on the app's icon: an overlay on its taskbar button on Windows, its Dock tile on macOS, the docks that show launcher counts on Linux |
| `tray` | Declared | While the window is open, an icon in the system tray with **Open** and **Close**; a click opens the window. Your page does not drive it |
| `alwaysOnTop` | Declared | Accepted in the manifest; no gesture uses it yet |

Whatever the manifest says, the window's page may write to the clipboard but never read it, and gets neither the microphone nor the camera, even where Timon's own window has them: a page that needs them keeps working in Timon. A frame of another origin inside your page gets nothing.

Installing, renaming and uninstalling an app is the person's decision alone: they install it from the **Settings** tab of your plugin's page with *Install as an app*, pick its name and logo, and Timon writes the launcher. *Uninstall as an app* removes the app and its launcher only: your plugin stays installed. Neither your plugin nor a mission can install, change or list the apps; inside the window, `useStandaloneApp()` is all your page sees of its own.

## Layout authors

A layout uses `kind: "layout"` and the single `root` slot. It is responsible for the chrome and the child slots it opens. Removing it also removes its child slots.

The Next route tree occupies the reserved `page` key **`next-router`**. Render it through `SlotKeyed` with `name: 'page'` and `entryKey: 'next-router'`. Rendering the entire page slot would stack unrelated pages. The supplied `plugin-blank-layout` demonstrates this minimal contract.

Theme tokens are independent of the root layout; replacing the chrome does not require replacing the user's palette. Keep geometry in a layout and colours in a [theme](theme.md).
