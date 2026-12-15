---
type: changed
---
Tasks a plugin creates from a background job, and tasks created with `strict_agent`, now run only on the agent they name: no other agent is chosen or created for them or for their review, merge and doc, and they only fall back to a backend someone set.
