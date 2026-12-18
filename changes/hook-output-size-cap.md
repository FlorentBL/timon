---
type: fixed
---
A hook that prints a lot of text no longer bloats the database: the output it reports in a mission is now cut at 4 KB per text and marked as truncated (adjustable with `TIMON_HOOK_OUTPUT_MAX_BYTES`).
