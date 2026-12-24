---
title: Install a plugin as an app
sidebar_position: 7
---

Some page plugins can become an app of your computer. The app opens the plugin's page alone, in a window of its own, without Timon's menu or side panels. It has its own name and icon in the Windows Start menu and taskbar, the Linux applications menu and dock, or the macOS Dock and app switcher. It still runs on the Timon installed on this computer: Timon starts by itself when you open the app.

An app's launcher is written by Timon's **desktop app**. In a web browser Timon cannot add anything to your computer: you can still install the app in your account, and open it in a browser tab, then add its launcher from the desktop app. On a phone, the app goes on the home screen instead: see [Mobile](#mobile).

## Install an app

1. Open **Marketplace**, click the plugin, then its **Settings** tab. A plugin that offers an app shows an **App** row, for example *Opens in its own window, as Acme Mail*. A plugin that is turned off says so: turn it on first.
2. Click **Install**. The dialog asks for a name and a logo, and shows a preview.
3. Click **Install** at the bottom of the dialog. The button shows *Installing…* while Timon adds the app to your account and writes its launcher on this computer, in one go. The dialog then confirms, for example *Acme Mail is installed*: click **Open** to start the app, or **Close**.

In a web browser, the same **Install** adds the app to your account only: the line above the button says *Its launcher is added from Timon's desktop app*, and the confirmation offers **Open in a tab**.

If the launcher cannot be written, the dialog says why above the buttons, for example when a file of yours stands where the launcher goes. The app is already in your account: fix the cause, then click **Install on this computer**.

Each person installs apps for their own account, up to 32 apps per account. An app installed on one computer is listed in your account on your other computers too. There, the dialog says *Installed in your account, not on this computer*, and its main button is **Install on this computer**.

### Choose the name

The dialog suggests the name the plugin gives, and you can type another one. The name appears under the icon and in the window's title, and it becomes a file name on your computer, so it must be valid on Windows, macOS and Linux. The dialog says why a name is refused:

- `< > : " / \ | ? *` are not allowed;
- the name cannot start or end with a space or a dot;
- names Windows keeps for devices are refused: `CON`, `PRN`, `AUX`, `NUL`, `COM0` to `COM9`, `LPT0` to `LPT9`, with or without an extension, `CONIN$` and `CONOUT$`;
- 64 characters at most, and fewer when the name is made of emoji or rare characters, which take more room in a macOS file name;
- invisible marks such as text-direction characters are refused;
- two of your apps cannot have the same name, whatever the case of the letters.

### Choose the logo

Pick one of these:

- **Plugin logo**: the icon the plugin provides for its app. *This plugin has none* means the plugin's icon could not be used; pick another option.
- **Generate a logo**: describe the app if you like, pick a style (**Flat**, **Outline**, **Gradient** or **Monogram**), then click **Generate**. An agent draws three logos; pick one, or click **Generate again**. The drawing runs on your main agent's provider (or, without one, on another provider set up on this Timon), as a short request without tools; it can take up to two minutes, and one request runs at a time. A drawing that holds anything other than shapes, colours and text is dropped. If no provider is set up on this Timon, the dialog says so. Nothing is kept until you install.
- **Import an image**: a PNG of 16 to 2048 pixels a side, or an SVG, 256 KB at most. Timon checks the file by its content, not by its name. An SVG that holds a script or a link to something outside the file is refused.
- **Initial badge**: a coloured disc with the first letter of the name.

The **Preview** shows the icon at 16, 32 and 128 pixels on a light and on a dark background, as it will look in a menu, a taskbar or a dock. Check that it stays readable at 16 pixels.

## Where to find the app

| System | Where the app appears |
| --- | --- |
| Windows | Start menu, in the **Timon Apps** folder, under the name you chose. The app's window has its own taskbar button with its logo, separate from Timon's. Right-click the button to pin it to the taskbar. |
| macOS | **Applications › Timon Apps** in your home folder (`~/Applications/Timon Apps/<name>.app`). Open it from the Finder, Launchpad or the Dock. It is an application of its own: its name and icon appear in the Dock, the app switcher (Cmd-Tab) and the menu bar, with **Quit** followed by the app name in its menu. To keep it in the Dock, right-click its icon and choose **Options › Keep in Dock**. |
| Linux | The applications menu or grid, among the utilities, with its icon. The app runs apart from Timon, so its window groups under the app's own icon in the dock or taskbar, separate from Timon's. Its launcher is `~/.local/share/applications/timon-app-<id>.desktop`. |

## Use the app

- **Open it** from its launcher, or from the **App** row of the plugin's **Settings** tab, with **Manage** then **Open**. If Timon is not running, it starts first; only the app's window opens, not Timon's main window. Opening the app again brings its window back rather than opening a second one.
- **Close its window** when you are done: Timon keeps running, in the notification area or the menu bar. The window remembers its size and place. On macOS and Linux the app runs apart from Timon: quitting Timon leaves the app's window open.
- **Badge and notifications**: if the plugin uses them, a count appears on the app's icon (on Linux, in docks that show counts, such as the Ubuntu dock and KDE's task manager), and the app can show system notifications under its name. The first time, Timon asks *Allow the app to show notifications?*; your answer is kept for this app until you uninstall it. Clicking a notification opens the app.
- **Tray icon**: an app whose plugin asks for one shows an icon in the system tray while its window is open, with **Open** and **Close** in its menu.
- **Email links**: an email app can offer, in its own settings, to open the email links of your computer. Timon then asks *Open email links with this app?*, and nothing changes unless you click **Use this app**. From then on, clicking an email address anywhere opens a new message in the app; it is never sent without you. Turn it off in the app, or pick another email app in your system's settings.
- **Links to other pages**: a link to another page of Timon opens in a Timon window, and the app's window stays on its page. A web address opens in your browser.
- **When Timon does not answer**, the window says so and reconnects by itself; **Try again now** tries at once. If your session ended, the window asks you to sign in again and then comes back to the app.

## Update an app

Open the **Settings** tab of the plugin's page and click **Manage** on the **App** row. The dialog shows **Open**, **Update** and **Uninstall**. Change the name or the logo, then click **Update**: Timon rewrites the launcher with the new name and icon. On macOS the old `.app` disappears and the new one takes its place in **Timon Apps**.

When you update Timon itself, nothing is needed. On macOS each app is rebuilt for the new version of Timon the next time you open it, or when Timon starts.

## Repair a launcher

If a launcher was removed from this computer, the line above the dialog's buttons says *Its launcher is missing on this computer*: click **Repair** at the end of that line to write it again. Timon also writes back, at each start, the launchers of the apps installed on this computer. Deleting a launcher by hand is therefore not the way to remove an app: uninstall it.

## Uninstall an app

Open the **Settings** tab of the plugin's page, click **Manage** on the **App** row, then **Uninstall**, and confirm with **Confirm uninstall**. Timon closes the app's window, removes its launcher, its icons and, on macOS, its `.app`, gives the email links back if the app had them, and removes the app from your account. The **Timon Apps** folder goes too once it is empty. Timon never removes a file it did not write: a copy of a shortcut you made yourself stays.

An app uninstalled from another of your computers loses its launcher on this one the next time Timon starts here.

Turning off or uninstalling the plugin does not uninstall the app: its launcher stays, and its window says the app is unavailable, with a button that opens Timon. Turn the plugin back on to use the app again.

## Mobile

On a phone or a tablet that reaches your Timon in its browser (for example through Tailscale, see [Remote access](../installation/remote-access.md)), an app goes on the home screen with its own name and logo, apart from Timon's icon. Opened from there, it fills the screen without the browser's bars.

1. Open **Marketplace**, then the plugin's page and its **Settings** tab, and tap **Install** (or **Manage** if the app is already in your account) on the **App** row. The line above the button says *On this phone, it goes on the home screen with its name and logo*.
2. Tap **Install**, then **Add to home screen**. The tab becomes the app's window.
3. In the app's window:
   - **Android** (Chrome, Edge, Brave…): tap **Add to home screen** in the line under the app's title, then confirm in the browser's dialog.
   - **iPhone and iPad**: tap **Share**, then **Add to Home Screen**, as the line under the app's title says. Every browser of iOS works; Safari is the usual one.

The line under the title can be closed with its cross: it stays closed for this app, until you come back from the plugin's page with **Add to home screen**. On Android, it only shows once the browser says the page can be installed; if it never appears, use the browser's menu, **Add to home screen** or **Install app**, from the app's window. The icon is the app's logo: a PNG logo is cut at the sizes the phone asks for, an SVG logo is used as it is (and drawn by the browser for the iPhone's icon), and an app without a logo gets its initial badge. On the icons Android shapes itself, and on the iPhone, the logo stands on a white plate.

To change the name or the logo, update the app from the plugin's page, then remove the icon from the home screen and add it again: iOS never refreshes an icon already added, and Android does it in its own time. Removing the icon from the home screen does not uninstall the app from your account.

**Badge and notifications on a phone**:

- **iPhone and iPad** (iOS 16.4 or later): the count appears on the app's icon once the app has been allowed to show notifications. The app asks the first time it sends one.
- **Android**: Chrome shows no count on the icon of a web app. The app's notifications appear under the browser's notifications, tagged with the app.
- A notification appears while the app's window is open, or still in the background. Tapping it opens the app's window. Timon's own push notifications (decisions waiting for you) are not sent on an app's behalf: an app that is not open sends nothing.

## Known limits

- A launcher is written from the desktop app only. A computer's browser adds the app to your account and opens it in a tab, without its own window or icon. A phone adds it to its home screen instead (see [Mobile](#mobile)).
- On a phone, an app's notifications only come while its window is open or in the background; Timon does not push them to a closed app.
- On Android, a web app shows no count on its icon.
- Uninstalling Timon leaves the launchers of your apps behind. Uninstall the apps first.
- On macOS, the app is built by the installed Timon application. After an update of Timon, the app may ask again whether it can show notifications.
- On macOS, the app keeps its own browser storage: something the plugin's page saved only in the browser, such as a display preference, may differ between the app and Timon's window.
- On Windows, a notification may show Timon as its sender rather than the app.
- On Linux, whether the window groups under the app's icon rather than Timon's depends on your desktop environment.
- The page in the app's window is the plugin's page alone: Timon's menus, widgets and side panels are not there.
