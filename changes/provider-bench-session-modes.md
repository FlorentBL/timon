---
type: added
---
Plugin authors: an ACP provider's `sessionModes` entry can list several mode ids in order of preference, and the provider bench checks, with `modes` in `acpSessionChecks`, which of the agent's modes each offered permission mode leaves the session in.
