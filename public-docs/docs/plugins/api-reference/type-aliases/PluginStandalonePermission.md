
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginStandalonePermission

> **PluginStandalonePermission** = `"notifications"` \| `"badge"` \| `"tray"` \| `"alwaysOnTop"`

What the window of a standalone app may ask the desktop for (API 30):
system notifications, a count on its icon, an icon in the system tray, and
staying above other windows. Shown when the app is installed; the desktop
grants none of them to a window whose plugin did not declare it.
