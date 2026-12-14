
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: SessionEnd

> **SessionEnd** = \{ `reason`: `"completed"`; \} \| \{ `message`: `string`; `reason`: `"failed"`; \} \| \{ `reason`: `"cancelled"`; \}

How a remote session ended on its own. A process says it by exiting; a
session with no process says it here, and the runner reads it exactly as
the matching exit:
  - `completed`: the agent closed the session cleanly — exit 0;
  - `failed`: it cannot go on; `message` is shown in the thread and kept as
    the mission's last words, like a CLI's stderr — a non-zero exit;
  - `cancelled`: someone stopped it on the agent's side — a deliberate stop,
    never a failure.
A stopped TURN is not a session end: `cancel()` makes `prompt` resolve with
`cancelled`, and the session goes on.
