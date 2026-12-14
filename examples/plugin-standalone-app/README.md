# plugin-standalone-app

Template of a `kind: page` plugin that a person can install as an app of their
system. Guide: [Page](../../public-docs/docs/plugins/page.md#standalone-apps).

- `route: /example-app`: the page, reachable in Timon as usual.
- `standalone` (API 30): the same page offered as an app, in a window of its
  own, without Timon's layout, with a name and an icon in the Dock, the
  taskbar or the launcher.
  - `route: ""`: the window opens the page itself; `inbox` would open
    `/example-app/inbox`. Always relative: no leading `/`, host or scheme.
  - `defaultName`: offered at install; the person may change it. It must be a
    valid file name on Windows, macOS and Linux (1 to 64 characters).
  - `icon`: an SVG or PNG of the package (256 KiB at most). An SVG must be a
    drawing only: no script, event attribute or external reference.
  - `minSize`: the smallest size of the window, in pixels.
  - `permissions`: what the window may ask the desktop for, among
    `notifications`, `badge`, `tray` and `alwaysOnTop`.

The block refuses keys it does not know: a misspelt one fails the install
instead of being ignored.

In its window, the page is shown alone. `useStandaloneApp()` from `@timon/ui`
is `null` in Timon's layout and gives the window otherwise: `setTitle`,
`setBadge` (needs `badge`) and `notify` (needs `notifications`). Guide:
[In its window](../../public-docs/docs/plugins/page.md#in-its-window).
