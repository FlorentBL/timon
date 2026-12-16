# Privacy policy: Timon for Chrome

The store asks for a public address for this text. Maintainers publish it at the documentation site
(`public-docs/docs/usage/chrome-extension.md`, section "Security and privacy") and give that address in the dashboard.

The full, maintained statement is [`../PRIVACY.md`](../PRIVACY.md). In short:

- Timon for Chrome sends nothing to any server of the Timon project or of anyone else. It talks only to the Timon daemon on the
  person's own computer, over a loopback address.
- No analytics, no telemetry, no advertising, no remote code, no third-party request.
- What it stores stays in the browser (`chrome.storage`): the pairing with the local daemon, the person's choices, and the rules the
  person writes (synchronised by Chrome across their own signed-in browsers). "Sign out" removes the pairing.
- It reads a page only when the person attaches it, asks about a selection or lends the tab, or when an agent the person allowed
  works in the tabs it opened (grouped under its name in the person's window when asked from the side panel, otherwise in a window of its own). It never reads password or payment fields, and never types in a password field.
- Dictation uses Chrome's own speech recognition, which may send audio to Google; it is off until the person accepts an explanation.
- Contact: open an issue at https://github.com/ai-timon/timon/issues
