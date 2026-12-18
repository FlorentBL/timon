---
title: Configuration
sidebar_position: 7
---

Timon reads `timon.config.json` from its data directory, normally `~/.timon`. Set `TIMON_HOME` to select a different instance directory. This is a process environment variable, not a JSON configuration key.

For a source installation, create the directory and write the following JSON, replacing the example paths with existing absolute paths on your machine:

```json
{
  "version": 1,
  "profile": "linux-desktop",
  "edition": "expert",
  "daemon": {
    "installDir": "/path/to/timon/orchestrator",
    "listen": {"host": "127.0.0.1", "port": 3000},
    "supervisor": "systemd-user"
  },
  "host": {"docker": "disabled"},
  "app": {
    "enabled": true,
    "listen": {"host": "127.0.0.1", "port": 3100},
    "publicUrl": "http://127.0.0.1:3100"
  }
}
```

Use `profile: "macos"` and `supervisor: "launchd"` on macOS, or `"windows"` for both on Windows. Use `linux-server` for a Linux server. Without a `profile` key, Timon uses the profile of the operating system it runs on: `linux-desktop` on a Linux machine with a desktop session, `linux-server` on one without. For Docker features, change `host.docker` as needed; do not enable both app serving modes.

## Where Timon keeps its files

Timon keeps everything in one data directory, the *Timon home*. In these docs `~` means your user folder: `/home/<user>` on Linux, `/Users/<user>` on macOS and `C:\Users\<user>` on Windows, which Windows also names `%USERPROFILE%`. Set `TIMON_HOME` to use another directory.

| What | Linux | macOS | Windows |
|---|---|---|---|
| Timon home | `~/.timon` | `~/.timon` | `%USERPROFILE%\.timon` |
| Configuration file | `~/.timon/timon.config.json` | `~/.timon/timon.config.json` | `%USERPROFILE%\.timon\timon.config.json` |
| Agents (`config.json`, `system-prompt.md`, `memory/`) | `~/.timon/agents/<name>/` | `~/.timon/agents/<name>/` | `%USERPROFILE%\.timon\agents\<name>\` |
| Project settings and memory (not your source code) | `~/.timon/projects/<slug>/` | `~/.timon/projects/<slug>/` | `%USERPROFILE%\.timon\projects\<slug>\` |
| Default working folder of the agents created during setup | `~/.timon/workspace/home/` | `~/.timon/workspace/home/` | `%USERPROFILE%\.timon\workspace\home\` |
| Installed plugins | `~/.timon/plugins/` | `~/.timon/plugins/` | `%USERPROFILE%\.timon\plugins\` |
| Custom LLM backends | `~/.timon/backends/<id>.json` | `~/.timon/backends/<id>.json` | `%USERPROFILE%\.timon\backends\<id>.json` |
| Logs (one file per day: `daemon-<date>.log`, `desktop-<date>.log`) | `~/.timon/tmp/` | `~/.timon/tmp/` | `%USERPROFILE%\.timon\tmp\` |
| Service output before the daemon starts | systemd journal: `journalctl --user -u timon-orchestrator` | `~/.timon/tmp/daemon.log` | `%USERPROFILE%\.timon\tmp\daemon.log` |
| Backups | `~/.timon/backups/` | `~/.timon/backups/` | `%USERPROFILE%\.timon\backups\` |
| A provider's per-conversation folders (what lets a conversation resume) | `~/.timon/provider-runs/` | `~/.timon/provider-runs/` | `%USERPROFILE%\.timon\provider-runs\` |
| Downloads a provider's CLI shares across conversations (Codex's plugin catalog and plugins) | `~/.timon/provider-cache/.shared/` | `~/.timon/provider-cache/.shared/` | `%USERPROFILE%\.timon\provider-cache\.shared\` |

Your projects' source code stays where you keep it; an agent's `cwd` is an absolute path to that folder, for example `/home/<user>/projects/<slug>` on Linux or `C:\Users\<user>\projects\<slug>` on Windows. Archives in `backups/` are written every night by the backup, on by default (see [Backups and the agent trash](../usage/settings.md#backups-and-the-agent-trash-system)). Deleted agents wait in `trash/agents/` until restored or purged.

A conversation's folder in `provider-runs/` is kept for 30 days after the conversation ends, so it can be resumed (the `TIMON_PROVIDER_SESSION_TTL_MS` setting). Reusable CLI downloads live in `provider-cache/.shared/<plugin>/`, shared by that provider's conversations. Per-profile CLI state lives separately in `provider-cache/<plugin>/profiles/` and can include settings or session data. To clear shared downloads, delete the provider's folder under `.shared/` while its conversations are idle. The next launch downloads the files again. After upgrading from a version that stored Codex downloads alongside `profiles/`, the first launch repopulates the shared downloads in `.shared/`.

At startup and once an hour, Timon asks SQLite to merge pending writes from finished Codex missions into their databases and reclaim the space used by `*.sqlite-wal` files. Timon skips active conversations and retries busy databases on the next pass. Leave these files in place until cleanup runs. They can contain the most recent changes to a conversation.

Setup does not ask for a working folder. The main orchestrator and the agents created with it start in the `workspace` folder of the Timon home, which Timon creates when needed. A configuration you write yourself, as in the source installation above, can point them to another existing absolute folder with the optional `workspacesRoot` key. An agent that already has a working directory keeps it.

## Resolution order

The loader merges the edition preset with your file, then applies schema defaults and supported environment overrides. Your file wins over the preset. Arrays are replaced, not concatenated.

Registry settings resolve in this order: **environment → `settings` in the file → saved UI setting → default**. The UI shows the source, so a value controlled by the environment or file cannot be changed by saving another UI value.

In the file, a registry setting goes under `settings`, by its name. For example, to keep a Linux server from installing the service that runs the built-in browser ([Run Timon on a headless server](headless-server.md#6-the-built-in-browser-on-a-server)), then run `timon service install`:

```json
{
  "settings": { "TIMON_BROWSER_HOST_SERVICE": false }
}
```

Two settings are read only from the environment or `settings` in the file, never from Settings, and apply at the next start: `TIMON_SQLITE_CACHE_MB` (64 by default, 1 to 4096) is the memory the database keeps for pages it read recently, and `TIMON_SQLITE_MMAP_MB` (256 by default, 0 to 2047) is how much of the database file is read through a memory map. Mapped pages are the system's file cache: they count in the daemon's memory use, and the system takes them back when memory runs short. Set `TIMON_SQLITE_MMAP_MB` to 0 if the Timon home sits on a network drive or a disk that reports errors.

`modules` controls bundled modules; `plugins` controls third-party plugins by manifest ID. Values can be `true`, `false`, `"auto"` or an options object with `enabled`. Plugin toggles recompose the loader without a daemon restart. Changes to daemon addresses, host configuration or process environment require an operator-managed restart.

:::warning Paths and credentials
Set `daemon.installDir` explicitly for source installations. Keep API credentials out of this file; use plugin secret settings or the secrets vault. Never disable authentication on a non-loopback listener.
:::

See the generated [configuration reference](config-reference.md) for every field, default and direct environment override.
