---
title: Brain (vaults)
sidebar_position: 4.9
---

**Brain** shows the notes of your Obsidian vaults as a disc: one dot per note, one link per `[[wikilink]]`. Open it from the **Brain** entry of the navigation.

Timon reads only the folders you declare. Nothing is detected on its own: with no vault declared, Brain is empty and says so.

## Declare vaults

You can keep as many vaults as you like, for example a personal one and one per client. Each has a name and a folder.

- **From Brain.** The bar above the disc has **Add a vault**. Type the absolute path of the folder, and a name if you want one (the folder's name is used otherwise). The daemon checks the path before it keeps it: the folder must exist, be a folder, and be readable. The same folder cannot be added twice.
- **From Settings.** **Settings → Memory → Obsidian → Obsidian vault folder** still takes one path. A vault set there is always the first vault, so an existing setup keeps working with no change. The **Brain vaults** setting (advanced) holds the others as a list; Brain edits it for you.

Adding, removing and filtering vaults needs the right to write settings, and a person at the screen: an agent cannot add a vault. **Remove** takes a vault out of Brain only; its folder and notes are not touched.

## Choose what Brain shows

The selector in the bar shows **one vault**, or **All vaults** to see them side by side. In **All vaults**, every vault is its own group, so each gets its own colour in the disc, and a link only joins notes of the same vault. With a single vault, the selector is not needed and Brain looks as before. Brain remembers your choice on this device.

A vault whose folder cannot be found (a disk that is not mounted, for example) stays in the list marked *folder not found* and is skipped until the folder is back.

## Folder colours

Brain gives each folder a colour, which you can change under **Folder colours** in the disc's settings. The **Vault graph** (3D) widget uses the same colours, and its full-screen view lists the folders. The widget shows the first vault, so its colours match the disc when that vault is selected.

## Leave folders out

Each vault has a list of excluded folders. Until you change it, a vault leaves out `.git`, `node_modules`, `.venv`, `venv`, `.obsidian`, `.trash` and `__pycache__`, so the markdown files of a package do not become notes.

Open **Excluded folders** in the bar and write one entry per line:

- a **name** (`node_modules`) matches a folder of that name at any depth;
- a **path** (`archive/old`) starts at the vault root and leaves out that folder and everything under it.

The list you save replaces the default one: keep `.git` or `node_modules` in it if you still want them left out. An empty list leaves nothing out.

## What stays inside a vault

Each vault has its own root. A note is read only if it really sits inside its vault: a symbolic link that points outside the vault is ignored, in the graph and when a note is opened.

## Not covered yet

- Linking notes across vaults, and a vault that is never combined with the others (for example to keep a work vault away from the combined view and from agents).
- Agents that use a vault (the librarian, the memory digests, the extra folders of a project) still use the **first** vault only.
- *Open in Obsidian* from the combined view does not open the right vault yet.
