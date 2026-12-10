---
type: fixed
---
Follow-up messages in a Codex mission no longer re-send the whole agent preamble on every turn, which cut the tokens such missions consume: only the instructions that changed since go out, and the whole preamble again after the thread was compacted, so the agent keeps its instructions.
