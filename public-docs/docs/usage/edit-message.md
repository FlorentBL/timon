---
title: Editing a message
sidebar_position: 3.4
---

You can change one of your own messages and send it again, as in the big chat apps. When the new version goes out, the old message and everything after it leave the conversation, and the agent forgets them: it answers the new message as if the old one had never been sent.

## Edit a message

1. Hover one of your messages and click **Edit** (the pencil). The button exists only under messages you typed, not under an agent's answer, a tool result or a card.
2. The message opens in place, ready to change. Nothing is removed yet: **Cancel** or <kbd>Escape</kbd> closes it and leaves the conversation as it was.
3. Press **Send** or <kbd>Enter</kbd> (<kbd>Shift</kbd>+<kbd>Enter</kbd> starts a new line). The message and everything after it leave the conversation, and the new text is sent in its place, with the images the original carried.

The conversation stays the same mission: same name, same place in the missions list. What you were typing in the message box is left alone.

If the new message cannot go out (the agent fails to start, for instance), the conversation ends on **The conversation was cut here · Undo the rewind**: undo brings everything back as it was, the agent's memory included, as long as nothing was sent since.

## What an edit does not undo

An edit changes the **conversation only**.

- **Files are not restored.** What the agent wrote, edited or deleted on disk stays as it is. Use [git](./git.md) or the task's worktree to go back on files.
- **Actions already done are not undone.** Kanban tasks it created, missions it started, messages it sent, commands it ran: they all stay.
- **Money spent stays spent.** The mission's cost and statistics still count the removed turns. The context gauge starts again at the next answer.

Removed turns no longer appear in the mission's history, its trace, its export or in mission search.

## When you can edit

- **Not while the agent works.** The pencil is greyed out, and pointing at it says the agent is working. Wait for the end of the turn, or [stop it](./missions.md#stopping-an-agent-or-a-whole-project), then edit.
- **Only in your own conversations.** Missions started by a Kanban task, a routine, a trigger or another agent cannot be edited.

## How the agent forgets

The first answer after an edit can take a moment longer than usual.

- **Claude and Codex** cut their own session at the edited message: the agent picks up exactly where the conversation now ends.
- **Other agents** (opencode, Pi, Hermes, GitHub Copilot and the rest) start a fresh session that continues from a summary of the conversation up to that message. The same happens with Claude or Codex if their own cut fails. The agent then keeps the gist of the earlier conversation rather than every detail.
