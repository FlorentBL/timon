---
type: fixed
---
A mission started by the orchestrator's own task no longer becomes its own parent, so the missions it leads to can delegate again instead of failing with `delegation_cycle`; missions already affected are repaired when Timon starts.
