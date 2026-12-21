---
type: fixed
---
`timon agent update` no longer stops the agent's running missions: they keep going and pick the change up at their next start, and the command says how many; `--restart-missions` restarts them now.
